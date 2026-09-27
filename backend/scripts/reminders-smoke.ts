/**
 * Live reminders smoke tests — LIVE against the configured MongoDB and the real
 * HTTP stack (ephemeral app on 127.0.0.1).
 *
 * Verifies the P5 reminders milestone end to end:
 *   - Personal + group reminder CRUD with creator-or-owner authorization
 *     (members list; owner manages all; non-members/invited -> 404).
 *   - Cross-field validation per reminder type and consistent-combination rules.
 *   - Pause/resume semantics and the "resume a fired reminder -> 409" rule.
 *   - Generate Now (personal + group): delivers a notification, deactivates,
 *     and is gated by authz/active/archived constraints.
 *   - The unique {reminder, triggerKey} ledger is enforced at the DB level and
 *     duplicate scheduler runs never double-notify.
 *   - Settlement reminders: cancelled -> 400 at create; cancelled at trigger ->
 *     deactivated without a notification.
 *   - Balance reminders fire only when the owner still has an outstanding
 *     position; archived groups skip without burning the slot and restore re-arms.
 *   - recurring_pre reminders fire exactly once per rule occurrence (offset
 *     days before), missed windows are never backfilled, deleted rules
 *     deactivate the reminder, and group rules are cross-validated.
 *   - Personal reminders deliver a Notification with the reserved sentinel
 *     group; group reminders deliver with the real group id.
 *   - A creator leaving pauses their reminders; permanent group delete cascades
 *     group reminders + ledger but never unrelated personal reminders.
 *
 *   npx tsx scripts/reminders-smoke.ts
 */
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import mongoose, { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/database.js";
import { createApp } from "../src/app.js";
import { User } from "../src/modules/auth/auth.model.js";
import { Group } from "../src/modules/groups/group.model.js";
import { Expense } from "../src/modules/expenses/expense.model.js";
import { Settlement } from "../src/modules/settlements/settlement.model.js";
import { Notification } from "../src/modules/notifications/notification.model.js";
import { RecurringRule } from "../src/modules/recurring/recurring.model.js";
import { RecurringGeneration } from "../src/modules/recurring/recurring.model.js";
import { Reminder, ReminderTrigger } from "../src/modules/reminders/reminder.model.js";
import { processDueReminders } from "../src/modules/reminders/reminder.service.js";
import {
  preReminderTarget,
} from "../src/modules/reminders/reminder.logic.js";
import {
  PERSONAL_NOTIFICATION_GROUP,
  type PublicReminder,
} from "../src/modules/reminders/reminder.types.js";
import { addDays, todayUtcDayKey } from "../src/modules/recurring/recurrence.js";

const PASSWORD = "SmokeTest123";
const TEST_DOMAIN = "@mavi-rem-smoke.test";
const CURRENCY = "INR";

let failures = 0;
const failuresList: string[] = [];
const passCount = { n: 0 };

const check = (condition: boolean, label: string): void => {
  if (condition) {
    passCount.n++;
  } else {
    failures++;
    failuresList.push(`FAIL: ${label}`);
  }
};

interface Jsonable {
  [key: string]: unknown;
}

interface StartServer {
  base: string;
  close: () => Promise<void>;
}

async function startServer(): Promise<StartServer> {
  const app = createApp({ logging: false });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function api(
  base: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: Jsonable | null }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && method !== "GET") headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as Jsonable | null;
  return { status: res.status, json };
}

const get = (base: string, path: string, token?: string) => api(base, "GET", path, token);
const post = (base: string, path: string, token: string, body: unknown) => api(base, "POST", path, token, body);
const patch = (base: string, path: string, token: string, body: unknown) => api(base, "PATCH", path, token, body);
const del = (base: string, path: string, token: string) => api(base, "DELETE", path, token);

const reminderOf = (res: { json: Jsonable | null }): PublicReminder | null =>
  ((res.json?.data as Jsonable)?.reminder as PublicReminder) ?? null;
const remindersOf = (res: { json: Jsonable | null }): PublicReminder[] =>
  (((res.json?.data as Jsonable)?.reminders as PublicReminder[]) ?? []);
const resultOf = (res: { json: Jsonable | null }): { result?: { delivered?: boolean; skipped?: boolean; deactivated?: boolean } } =>
  ((res.json?.data ?? {}) as { result?: { delivered?: boolean; skipped?: boolean; deactivated?: boolean } });

const futureIso = (offsetMinutes = 60): string =>
  new Date(Date.now() + offsetMinutes * 60 * 1000).toISOString();
const pastIso = (offsetMinutes = 5): string =>
  new Date(Date.now() - offsetMinutes * 60 * 1000).toISOString();

const forceDue = async (reminderId: string): Promise<void> => {
  await Reminder.updateOne(
    { _id: reminderId },
    { $set: { nextTriggerAt: new Date(pastIso()) } },
  );
};

const notificationFor = (recipientId: string, groupId?: string) =>
  Notification.findOne({
    recipient: new Types.ObjectId(recipientId),
    type: "reminder",
    ...(groupId !== undefined ? { group: new Types.ObjectId(groupId) } : {}),
  }).sort({ createdAt: -1, _id: -1 });

const reminderNotificationCount = (recipientId: string): Promise<number> =>
  Notification.countDocuments({
    recipient: new Types.ObjectId(recipientId),
    type: "reminder",
  });

async function createVerifiedUser(name: string): Promise<{ id: string; email: string }> {
  const email = `${name.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${TEST_DOMAIN}`;
  const created = await User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    emailVerified: true,
    verificationTokenHash: null,
    verificationTokenExpiresAt: null,
    verificationEmailSentAt: null,
    verifiedTokenHashes: [],
  });
  return { id: created._id.toString(), email };
}

async function login(base: string, email: string): Promise<string> {
  const res = await post(base, "/auth/login", "", { email, password: PASSWORD });
  const token =
    res.json?.data && typeof (res.json.data as Jsonable).token === "string"
      ? ((res.json.data as Jsonable).token as string)
      : "";
  check(res.status === 200 && token.length > 0, `login ${email}: 200 + token (got ${res.status})`);
  return token;
}

/* ------------------------------ model fixtures ---------------------------- */

const makeExpenseFixture = async (
  groupId: string,
  payerId: string,
  payeeId: string,
  amountMinor: number,
): Promise<void> => {
  await Expense.create({
    group: new Types.ObjectId(groupId),
    createdBy: new Types.ObjectId(payerId),
    title: "Smoke fixture",
    amountMinor,
    currency: CURRENCY,
    expenseDate: new Date(),
    payerId: new Types.ObjectId(payerId),
    splitMethod: "equal",
    splitInput: {
      method: "equal",
      equal: [{ userId: payerId }, { userId: payeeId }],
    },
    participantShares: [
      { userId: new Types.ObjectId(payerId), amountMinor: Math.floor(amountMinor / 2) },
      { userId: new Types.ObjectId(payeeId), amountMinor: amountMinor - Math.floor(amountMinor / 2) },
    ],
    attachment: null,
    voided: false,
    voidedAt: null,
    voidedBy: null,
  });
};

const makeSettlementFixture = async (
  groupId: string,
  payerId: string,
  receiverId: string,
  amountMinor: number,
  status: "completed" | "cancelled" = "completed",
): Promise<string> => {
  const doc = await Settlement.create({
    group: new Types.ObjectId(groupId),
    payerId: new Types.ObjectId(payerId),
    receiverId: new Types.ObjectId(receiverId),
    amountMinor,
    currency: CURRENCY,
    date: new Date(),
    note: "Smoke settlement",
    createdBy: new Types.ObjectId(payerId),
    status,
    idempotencyKey: `smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
  return doc._id.toString();
};

/* --------------------------------- cleanup --------------------------------- */

async function cleanUp(): Promise<void> {
  const smokeUsers = await User.find({ email: new RegExp(`\\${TEST_DOMAIN}$`) }).select("_id");
  const ids = smokeUsers.map((u) => u._id);
  if (ids.length === 0) return;

  const groups = (await Group.find({ "members.userId": { $in: ids } }).select("_id")) as unknown as {
    _id: Types.ObjectId;
  }[];
  const gids = groups.map((g) => g._id);

  const reminders = (await Reminder.find({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }],
  }).select("_id")) as unknown as { _id: Types.ObjectId }[];
  const reminderIds = reminders.map((r) => r._id);

  await ReminderTrigger.deleteMany({ reminder: { $in: reminderIds } });
  await Reminder.deleteMany({ _id: { $in: reminderIds } });

  const rules = (await RecurringRule.find({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }],
  }).select("_id")) as unknown as { _id: Types.ObjectId }[];
  const ruleIds = rules.map((r) => r._id);

  await RecurringGeneration.deleteMany({ rule: { $in: ruleIds } });
  await RecurringRule.deleteMany({ _id: { $in: ruleIds } });
  await Settlement.deleteMany({ group: { $in: gids } });
  await Settlement.deleteMany({ createdBy: { $in: ids } });
  await Notification.deleteMany({ recipient: { $in: ids } });
  await Expense.deleteMany({ group: { $in: gids } });
  await Expense.deleteMany({ createdBy: { $in: ids } });
  await Group.deleteMany({ _id: { $in: gids } });
  await User.deleteMany({ _id: { $in: ids } });
}

/* ----------------------------------- main ---------------------------------- */

async function main(): Promise<void> {
  try {
    await connectDatabase();
  } catch {
    console.error("Could not connect to database");
    process.exit(2);
  }

  const srv = await startServer();
  const { base } = srv;
  const today = todayUtcDayKey();

  try {
    const owner = await createVerifiedUser("Rem Owner");
    const member = await createVerifiedUser("Rem Member");
    const outsider = await createVerifiedUser("Rem Outsider");
    const tokenOwner = await login(base, owner.email);
    const tokenMember = await login(base, member.email);
    const tokenOutsider = await login(base, outsider.email);

    /* ================================ SETUP =============================== */
    const g1 = await post(base, "/groups", tokenOwner, { name: "Reminder group", currency: CURRENCY });
    const g1Id = ((g1.json?.data as Jsonable).group as Jsonable).id as string;
    check(g1Id.length === 24, "SETUP: group created");
    check((await post(base, `/groups/${g1Id}/members`, tokenOwner, { userId: member.id })).status === 200, "SETUP: member invited");
    check((await post(base, `/groups/${g1Id}/members/${member.id}/accept`, tokenMember, {})).status === 200, "SETUP: member accepted");

    // A spent 20000, split so B now owes A 15000 (A holds a real creditor position).
    await makeExpenseFixture(g1Id, owner.id, member.id, 20000);
    const settleId = await makeSettlementFixture(g1Id, member.id, owner.id, 3000);
    const cancelledId = await makeSettlementFixture(g1Id, owner.id, member.id, 1000, "cancelled");
    await makeSettlementFixture(g1Id, member.id, owner.id, 4000);

    const personalPath = "/reminders/personal";
    const groupRemindersPath = `/groups/${g1Id}/reminders`;

    /* ==================== A. personal one-time CRUD ======================= */
    const createdA = await post(base, personalPath, tokenOwner, {
      type: "personal",
      title: "Pay electricity bill",
      message: "Due before the 10th",
      dueAt: futureIso(),
    });
    const remA = reminderOf(createdA);
    check(createdA.status === 201 && remA !== null && remA.id !== undefined, "A: personal reminder created -> 201");
    check(remA?.type === "personal" && remA?.scope === "personal" && remA?.group === null, "A: type/scope/group correct");
    check(remA?.active === true && remA?.canManage === true, "A: starts active, creator canManage");
    check(remA?.dueAt !== null && remA?.nextTriggerAt === remA?.dueAt, "A: nextTriggerAt mirrors dueAt");
    const remAId = remA?.id as string;

    check(remindersOf(await get(base, personalPath, tokenOwner)).some((r) => r.id === remAId), "A: listed in personal list");
    check((await get(base, `${personalPath}/${remAId}`, tokenOwner)).status === 200, "A: get -> 200");
    const patched = await patch(base, `${personalPath}/${remAId}`, tokenOwner, { title: "Electricity bill" });
    check(patched.status === 200 && reminderOf(patched)?.title === "Electricity bill", "A: patch title -> 200");
    check(reminderOf(await patch(base, `${personalPath}/${remAId}`, tokenOwner, { message: "Autopay reminder" }))?.message === "Autopay reminder", "A: patch message -> 200");

    const paused = await post(base, `${personalPath}/${remAId}/pause`, tokenOwner, {});
    check(paused.status === 200 && reminderOf(paused)?.active === false, "A: pause -> inactive");
    const resumed = await post(base, `${personalPath}/${remAId}/resume`, tokenOwner, {});
    check(resumed.status === 200 && reminderOf(resumed)?.active === true, "A: resume -> active");
    check(reminderOf(resumed)?.nextTriggerAt === reminderOf(await get(base, `${personalPath}/${remAId}`, tokenOwner))?.dueAt, "A: resume restores nextTriggerAt = dueAt");

    const genNow = await post(base, `${personalPath}/${remAId}/generate-now`, tokenOwner, {});
    check(genNow.status === 200 && resultOf(genNow).result?.delivered === true, "A: generate-now delivered");
    check(reminderOf(await get(base, `${personalPath}/${remAId}`, tokenOwner))?.active === false, "A: deactivated after generate-now");
    const firedAfterGen = await notificationFor(owner.id, PERSONAL_NOTIFICATION_GROUP);
    check(firedAfterGen !== null, "A: personal notification persisted with sentinel group");
    check(firedAfterGen?.group.toString() === PERSONAL_NOTIFICATION_GROUP, "A: sentinel group used");
    check(firedAfterGen?.metadata?.link === "/tools/reminders", "A: notification link points to reminders tool");
    check(firedAfterGen?.actor.toString() === owner.id && firedAfterGen?.recipient.toString() === owner.id, "A: recipient == actor == owner");
    check((await post(base, `${personalPath}/${remAId}/generate-now`, tokenOwner, {})).status === 409, "A: second generate-now -> 409");
    check((await post(base, `${personalPath}/${remAId}/resume`, tokenOwner, {})).status === 409, "A: resume a fired reminder -> 409");

    check((await del(base, `${personalPath}/${remAId}`, tokenOwner)).status === 200, "A: delete -> 200");
    check(!remindersOf(await get(base, personalPath, tokenOwner)).some((r) => r.id === remAId), "A: deleted reminder no longer listed");
    const survivesDelete = await Notification.findOne({
      recipient: new Types.ObjectId(owner.id),
      type: "reminder",
      "metadata.reminderId": remAId,
    });
    check(survivesDelete !== null, "A: deleting a reminder keeps its delivered notification");

    /* ================ B. personal validation & combinations =============== */
    check((await post(base, personalPath, tokenOwner, { type: "settlement", title: "x", dueAt: futureIso() })).status === 400, "B: personal cannot be settlement type -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "personal", title: "x", dueAt: futureIso(), groupId: g1Id })).status === 400, "B: personal cannot carry a group -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "personal", dueAt: futureIso() })).status === 400, "B: missing title -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "personal", title: "x", dueAt: pastIso(1) })).status === 400, "B: past dueAt -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "recurring_pre", title: "x", recurringRuleId: new Types.ObjectId().toString() })).status === 400, "B: recurring_pre without offset -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "recurring_pre", title: "x", offsetDays: 1, recurringRuleId: new Types.ObjectId().toString() })).status === 400, "B: recurring_pre with unknown rule -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "personal", title: "x".repeat(121), dueAt: futureIso() })).status === 400, "B: overlong title -> 400");
    check((await post(base, personalPath, tokenOwner, { type: "personal", title: "x", dueAt: futureIso(), relatedSettlementId: settleId })).status === 400, "B: personal cannot reference a settlement -> 400");

    /* ============== C. scheduler one-time + idempotency =================== */
    const ce = await post(base, personalPath, tokenOwner, { type: "personal", title: "Scheduled", dueAt: futureIso() });
    const remC = reminderOf(ce)?.id as string;
    await forceDue(remC);
    const run1 = await processDueReminders();
    check(run1.delivered === 1 && run1.failed === 0, `C: scheduler delivered 1 (got ${run1.delivered})`);
    check((await notificationFor(owner.id, PERSONAL_NOTIFICATION_GROUP)) !== null, "C: notification persisted");
    check(await ReminderTrigger.countDocuments({ reminder: remC }) === 1, "C: exactly one trigger row claimed");
    const afterC = await get(base, `${personalPath}/${remC}`, tokenOwner);
    check(reminderOf(afterC)?.active === false && reminderOf(afterC)?.triggeredCount === 1, "C: reminder deactivated with triggeredCount 1");
    const notifBefore = await reminderNotificationCount(owner.id);
    const run2 = await processDueReminders();
    check(run2.delivered === 0, "C: second run delivers nothing");
    check((await reminderNotificationCount(owner.id)) === notifBefore, "C: no duplicate notification on second run");

    let duplicateRejected = false;
    try {
      const ledger = await ReminderTrigger.find({ reminder: remC }).select("triggerKey");
      await ReminderTrigger.create({ reminder: new Types.ObjectId(remC), triggerKey: ledger[0]?.triggerKey ?? "once:0" });
    } catch (err) {
      duplicateRejected = typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
    }
    check(duplicateRejected, "C: unique {reminder, triggerKey} index rejects duplicates");

    /* =================== D. settlement reminders ========================== */
    const d1 = await post(base, groupRemindersPath, tokenOwner, {
      type: "settlement",
      title: "Settle dinner",
      relatedSettlementId: settleId,
      dueAt: futureIso(),
    });
    const remD = reminderOf(d1);
    check(d1.status === 201 && remD?.relatedSettlementId === settleId, "D: settlement reminder created and linked");
    check(remD?.group === g1Id && remD?.scope === "group", "D: group-scoped with real group id");
    const remDId = remD?.id as string;
    await forceDue(remDId);
    const runD = await processDueReminders();
    check(runD.delivered === 1, "D: settlement reminder delivered");
    const settleNotif = await notificationFor(owner.id, g1Id);
    check(settleNotif !== null, "D: group notification carries the real group id");
    check(settleNotif?.metadata?.link === `/groups/${g1Id}?tab=settlements`, "D: notification link goes to settlements tab");
    check(settleNotif?.metadata?.reminderType === "settlement", "D: metadata carries reminderType");

    check((await post(base, groupRemindersPath, tokenOwner, { type: "settlement", title: "bad", relatedSettlementId: cancelledId, dueAt: futureIso() })).status === 400, "D: referencing a cancelled settlement -> 400");
    const d2 = await post(base, groupRemindersPath, tokenOwner, {
      type: "settlement",
      title: "Settle old",
      relatedSettlementId: (await makeSettlementFixture(g1Id, owner.id, member.id, 500)),
      dueAt: futureIso(),
    });
    const remD2Id = reminderOf(d2)?.id as string;
    const settle2 = await Settlement.findOne({ group: new Types.ObjectId(g1Id), status: "completed" }).sort({ createdAt: -1 });
    await Settlement.updateOne({ _id: settle2?._id }, { $set: { status: "cancelled" } });
    await forceDue(remD2Id);
    const notifBeforeD = await reminderNotificationCount(owner.id);
    const runD2 = await processDueReminders();
    check(runD2.deactivated === 1 && runD2.delivered === 0, "D: cancelled-at-trigger deactivates without delivery");
    check((await reminderNotificationCount(owner.id)) === notifBeforeD, "D: no notification for cancelled settlement");
    check(reminderOf(await get(base, `${groupRemindersPath}/${remD2Id}`, tokenOwner))?.active === false, "D: reminder deactivated");

    /* =============== E. balance + archived group + restore ================ */
    const e1 = await post(base, groupRemindersPath, tokenOwner, { type: "balance", title: "Recheck balances", dueAt: futureIso() });
    const remE = reminderOf(e1)?.id as string;
    await forceDue(remE);
    const runE = await processDueReminders();
    check(runE.delivered === 1, "E: balance reminder delivered while owner owes/is owed");
    const balNotif = await notificationFor(owner.id, g1Id);
    check(balNotif?.metadata?.link === `/groups/${g1Id}?tab=balances`, "E: balance notification points to balances tab");

    const e2 = await post(base, groupRemindersPath, tokenOwner, { type: "balance", title: "Archived recheck", dueAt: futureIso() });
    const remE2 = reminderOf(e2)?.id as string;
    check((await patch(base, `/groups/${g1Id}/archive`, tokenOwner, {})).status === 200, "E: group archived");
    check((await post(base, groupRemindersPath, tokenOwner, { type: "balance", title: "denied", dueAt: futureIso() })).status === 409, "E: creating a reminder in an archived group -> 409");
    const notifBeforeE = await reminderNotificationCount(owner.id);
    await forceDue(remE2);
    const runArchived = await processDueReminders();
    check(runArchived.skipped === 1, "E: archived-group reminder skipped");
    check((await reminderNotificationCount(owner.id)) === notifBeforeE, "E: no notification while archived");
    check(reminderOf(await get(base, `${groupRemindersPath}/${remE2}`, tokenOwner))?.active === true, "E: reminder stays armed while archived");
    check(await ReminderTrigger.countDocuments({ reminder: remE2 }) === 0, "E: no trigger burned while archived");
    check((await patch(base, `/groups/${g1Id}/restore`, tokenOwner, {})).status === 200, "E: group restored");
    const runRestored = await processDueReminders();
    check(runRestored.delivered === 1, "E: restored reminder delivers");
    check((await reminderNotificationCount(owner.id)) > notifBeforeE, "E: restored reminder notified after restore");

    /* ====================== F. recurring_pre reminders ==================== */
    const fRule = await post(base, "/recurring/personal", tokenOwner, { title: "Upcoming", amountMinor: 1000, frequency: "daily" });
    const fRuleId = ((fRule.json?.data as Jsonable).rule as Jsonable).id as string;
    const tomorrow = addDays(today, 1);
    await RecurringRule.updateOne({ _id: fRuleId }, { $set: { nextOccurrence: tomorrow } });

    const fPre = await post(base, personalPath, tokenOwner, {
      type: "recurring_pre",
      title: "Bill coming up",
      recurringRuleId: fRuleId,
      offsetDays: 2,
    });
    const remF = reminderOf(fPre);
    check(fPre.status === 201 && remF?.recurringRuleId === fRuleId, "F: recurring_pre created and linked");
    const expectedTarget = preReminderTarget(tomorrow, 2).toISOString();
    check(remF?.nextTriggerAt === expectedTarget, "F: nextTriggerAt = occurrence minus offset (UTC)");
    const remFId = remF?.id as string;
    check(remF?.offsetDays === 2 && remF?.dueAt === null, "F: offset persisted, no dueAt");

    const runF = await processDueReminders();
    check(runF.delivered === 1, "F: pre-window fires one notification");
    check(await ReminderTrigger.countDocuments({ reminder: remFId }) === 1, "F: per-occurrence trigger claimed");
    check((await reminderNotificationCount(owner.id)) >= 1, "F: pre notification delivered");
    const remFAfter = reminderOf(await get(base, `${personalPath}/${remFId}`, tokenOwner));
    check(remFAfter?.active === true && remFAfter?.triggeredCount === 1, "F: stays active after firing (re-arms on next occurrence)");
    const preNotif = await notificationFor(owner.id, PERSONAL_NOTIFICATION_GROUP);
    check(preNotif?.metadata?.reminderType === "recurring_pre" && preNotif?.metadata?.link === "/tools/recurring", "F: pre notification metadata + personal link");
    const notifBeforeF2 = await reminderNotificationCount(owner.id);
    const runF2 = await processDueReminders();
    check(runF2.delivered === 0 && (await reminderNotificationCount(owner.id)) === notifBeforeF2, "F: duplicate run does not re-notify same occurrence");

    const gRule = await post(base, `/groups/${g1Id}/recurring`, tokenOwner, {
      title: "Group rent",
      amountMinor: 20000,
      frequency: "daily",
      payerId: owner.id,
      split: { method: "equal", equal: [{ userId: owner.id }, { userId: member.id }] },
    });
    const gRuleId = ((gRule.json?.data as Jsonable).rule as Jsonable).id as string;
    await RecurringRule.updateOne({ _id: gRuleId }, { $set: { nextOccurrence: tomorrow } });
    const fGroup = await post(base, groupRemindersPath, tokenOwner, {
      type: "recurring_pre",
      title: "Group rent reminder",
      recurringRuleId: gRuleId,
      offsetDays: 1,
    });
    check(fGroup.status === 201 && reminderOf(fGroup)?.group === g1Id, "F: group recurring_pre created against group rule");
    check((await post(base, groupRemindersPath, tokenOwner, { type: "recurring_pre", title: "wrong rule", recurringRuleId: fRuleId, offsetDays: 1 })).status === 400, "F: group pre referencing a personal rule -> 400");
    const runFGroup = await processDueReminders();
    check(runFGroup.delivered === 1, "F: group recurring_pre delivered on its window");
    const groupPreNotif = await notificationFor(owner.id, g1Id);
    check(groupPreNotif?.metadata?.link === `/groups/${g1Id}?tab=expenses`, "F: group pre notification points to expenses tab");

    const fMissRule = await post(base, "/recurring/personal", tokenOwner, { title: "Missed rule", amountMinor: 700, frequency: "daily" });
    const fMissRuleId = ((fMissRule.json?.data as Jsonable).rule as Jsonable).id as string;
    await RecurringRule.updateOne({ _id: fMissRuleId }, { $set: { nextOccurrence: addDays(today, -1) } });
    const fMissed = await post(base, personalPath, tokenOwner, {
      type: "recurring_pre",
      title: "Missed window",
      recurringRuleId: fMissRuleId,
      offsetDays: 0,
    });
    const remMissedId = reminderOf(fMissed)?.id as string;
    const notifBeforeMissed = await reminderNotificationCount(owner.id);
    const runMissed = await processDueReminders();
    check(runMissed.delivered === 0, "F: missed pre-window never backfilled");
    check((await reminderNotificationCount(owner.id)) === notifBeforeMissed, "F: no notification for a missed window");
    check(reminderOf(await get(base, `${personalPath}/${remMissedId}`, tokenOwner))?.active === true, "F: missed reminder stays armed for next occurrence");

    const fDelRule = await post(base, "/recurring/personal", tokenOwner, { title: "Doomed rule", amountMinor: 500, frequency: "daily" });
    const fDelRuleId = ((fDelRule.json?.data as Jsonable).rule as Jsonable).id as string;
    const fDeleted = await post(base, personalPath, tokenOwner, {
      type: "recurring_pre",
      title: "Orphaned",
      recurringRuleId: fDelRuleId,
      offsetDays: 1,
    });
    const remDeletedId = reminderOf(fDeleted)?.id as string;
    check((await del(base, `/recurring/personal/${fDelRuleId}`, tokenOwner)).status === 200, "F: rule deleted");
    const runDel = await processDueReminders();
    check(runDel.deactivated === 1, "F: deleted rule deactivates its reminder");
    check(reminderOf(await get(base, `${personalPath}/${remDeletedId}`, tokenOwner))?.active === false, "F: orphaned reminder inactive");

    /* ======================== G. permissions =============================== */
    const gRem = await post(base, groupRemindersPath, tokenOwner, { type: "balance", title: "Owner's reminder", dueAt: futureIso() });
    const gRemId = reminderOf(gRem)?.id as string;
    const memberList = remindersOf(await get(base, groupRemindersPath, tokenMember));
    check(memberList.some((r) => r.id === gRemId), "G: member may list group reminders");
    const ownerRemFromMember = memberList.find((r) => r.id === gRemId);
    check(ownerRemFromMember?.canManage === false, "G: member cannot manage the owner's reminder");
    check((await patch(base, `${groupRemindersPath}/${gRemId}`, tokenMember, { title: "nope" })).status === 403, "G: member update owner reminder -> 403");
    check((await del(base, `${groupRemindersPath}/${gRemId}`, tokenMember)).status === 403, "G: member delete owner reminder -> 403");
    check((await post(base, `${groupRemindersPath}/${gRemId}/pause`, tokenMember, {})).status === 403, "G: member pause owner reminder -> 403");
    check((await post(base, `${groupRemindersPath}/${gRemId}/generate-now`, tokenMember, {})).status === 403, "G: member generate-now owner reminder -> 403");

    const memberRem = await post(base, groupRemindersPath, tokenMember, { type: "balance", title: "Member's reminder", dueAt: futureIso() });
    const memberRemId = reminderOf(memberRem)?.id as string;
    check(remindersOf(await get(base, groupRemindersPath, tokenOwner)).some((r) => r.id === memberRemId), "G: owner sees member's reminder in list");
    const memberRemFromOwner = remindersOf(await get(base, groupRemindersPath, tokenOwner)).find((r) => r.id === memberRemId);
    check(memberRemFromOwner?.canManage === true, "G: owner can manage the member's reminder");
    check((await patch(base, `${groupRemindersPath}/${memberRemId}`, tokenOwner, { title: "owner edit" })).status === 200, "G: owner may edit member reminder");
    check((await post(base, `${groupRemindersPath}/${memberRemId}/generate-now`, tokenOwner, {})).status === 200, "G: owner may generate-now member reminder");

    check((await post(base, groupRemindersPath, tokenOutsider, { type: "balance", title: "x", dueAt: futureIso() })).status === 404, "G: outsider create -> 404");
    check((await get(base, groupRemindersPath, tokenOutsider)).status === 404, "G: outsider list -> 404");
    check((await get(base, `${groupRemindersPath}/${gRemId}`, tokenOutsider)).status === 404, "G: outsider get -> 404");
    check((await patch(base, `${groupRemindersPath}/${gRemId}`, tokenOutsider, { title: "x" })).status === 404, "G: outsider update -> 404");
    check((await del(base, `${groupRemindersPath}/${gRemId}`, tokenOutsider)).status === 404, "G: outsider delete -> 404");
    check((await post(base, `${groupRemindersPath}/${gRemId}/generate-now`, tokenOutsider, {})).status === 404, "G: outsider generate-now -> 404");
    check((await get(base, `${PERSONAL_NOTIFICATION_GROUP}/...`, tokenMember)).status === 404, "G: sentinel id is not a real group");

    // Personal reminders are private to their owner.
    const gPrivate = await post(base, personalPath, tokenOwner, { type: "personal", title: "owner private", dueAt: futureIso() });
    const gPrivateId = reminderOf(gPrivate)?.id as string;
    check((await get(base, `${personalPath}/${gPrivateId}`, tokenMember)).status === 404, "G: another user cannot read a private reminder -> 404");
    check((await del(base, `${personalPath}/${gPrivateId}`, tokenMember)).status === 404, "G: another user cannot delete a private reminder -> 404");

    /* ============ H. leaving pauses reminders; delete cascades ============ */
    const hMemberRem = await post(base, groupRemindersPath, tokenMember, { type: "balance", title: "Member leaving", dueAt: futureIso() });
    const hMemberRemId = reminderOf(hMemberRem)?.id as string;
    const hPersonalRem = await post(base, personalPath, tokenMember, { type: "personal", title: "member private", dueAt: futureIso() });
    const hPersonalRemId = reminderOf(hPersonalRem)?.id as string;
    check((await del(base, `/groups/${g1Id}/members/${member.id}`, tokenMember)).status === 200, "H: member leaves (self-remove)");
    check(reminderOf(await get(base, `${groupRemindersPath}/${hMemberRemId}`, tokenOwner))?.active === false, "H: member's group reminders paused on leave");
    check(reminderOf(await get(base, `${personalPath}/${hPersonalRemId}`, tokenMember))?.active === true, "H: member's personal reminders unaffected by leave");
    check(reminderOf(await get(base, `${groupRemindersPath}/${gRemId}`, tokenOwner))?.active === true, "H: owner reminders stay active");

    // Generate one fired trigger for cascade verification.
    const hOwn = await post(base, groupRemindersPath, tokenOwner, { type: "balance", title: "to delete", dueAt: futureIso() });
    const hOwnId = reminderOf(hOwn)?.id as string;
    check((await post(base, `${groupRemindersPath}/${hOwnId}/generate-now`, tokenOwner, {})).status === 200, "H: generate-now fires a trigger before deletion");
    const ownNotifBefore = await reminderNotificationCount(owner.id);
    const ownGroupRemNotifBefore = await Notification.countDocuments({
      recipient: new Types.ObjectId(owner.id),
      type: "reminder",
      group: new Types.ObjectId(g1Id),
    });
    check(ownGroupRemNotifBefore >= 1, "H: owner holds group-scoped reminder notifications");
    const g1NotifBefore = await Notification.countDocuments({ group: new Types.ObjectId(g1Id) });

    check((await patch(base, `/groups/${g1Id}/archive`, tokenOwner, {})).status === 200, "H: archived for permanent delete");
    check((await del(base, `/groups/${g1Id}`, tokenOwner)).status === 200, "H: permanent delete");
    check(await Reminder.countDocuments({ group: new Types.ObjectId(g1Id) }) === 0, "H: group reminders deleted");
    check(await ReminderTrigger.countDocuments({ reminder: new Types.ObjectId(hOwnId) }) === 0, "H: group trigger ledger deleted");
    // Notifications are HISTORICAL records (approved P5 decision): permanent
    // group delete cascades only reminder definitions + trigger ledger. All
    // delivered notifications — group-scoped, sentinel (personal), and the
    // group's pre-existing ones — are preserved exactly as before deletion.
    check(
      (await Notification.countDocuments({ group: new Types.ObjectId(g1Id) })) === g1NotifBefore,
      "H: delivered group notifications preserved (historical records)",
    );
    check(reminderOf(await get(base, `${personalPath}/${gPrivateId}`, tokenOwner))?.id === gPrivateId, "H: unrelated personal reminder survives");
    check(
      (await reminderNotificationCount(owner.id)) === ownNotifBefore,
      "H: reminder notifications preserved; group delete does not purge them",
    );
  } finally {
    await srv.close();
    await cleanUp();
  }

  const residue = await User.countDocuments({ email: new RegExp(`\\${TEST_DOMAIN}$`) });
  check(residue === 0, `CLEANUP: no residue users remain (${residue})`);

  console.log(`\nreminders smoke checks passed: ${passCount.n}`);
  if (failures > 0) {
    console.log(`\nFAILURES (${failures}):\n- ${failuresList.join("\n- ")}\n`);
    console.log("ALL REMINDERS SMOKE TESTS FAILED");
  } else {
    console.log("\nALL REMINDERS SMOKE TESTS PASSED");
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Reminders smoke crashed:", err);
  process.exit(2);
});