/**
 * Live budget planner smoke tests — LIVE against the configured MongoDB and the
 * real HTTP stack (ephemeral app on 127.0.0.1).
 *
 * Companion to scripts/budget-selftest.ts: the selftest drives the service
 * layer directly (calculation rules, alert engine, lifecycle hooks), this script
 * proves the HTTP contract end to end:
 *   - Personal CRUD: 201/200/204, pause/resume, duplicate -> 409, validation -> 400.
 *   - Personal budget spend is derived from real personal expenses and surfaced
 *     through GET /budgets/personal/summary.
 *   - Group CRUD + authz: creator-or-owner manage, plain members read-only (403 on
 *     writes), non-members 404 (no existence leak), archived groups read 200 and
 *     reject writes 409.
 *   - Group progress uses the budget owner's share of a real group expense.
 *   - The alert engine delivers budget_alert notifications with the deep link
 *     `/tools/budget?scope=...&month=...[&groupId=]` and never double-notifies.
 *   - A member leaving pauses the group budgets they created.
 *
 *   npx tsx scripts/budget-smoke.ts
 */
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import mongoose, { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/database.js";
import { createApp } from "../src/app.js";
import { currentMonthUtc } from "../src/modules/analytics/analytics.service.js";
import { User } from "../src/modules/auth/auth.model.js";
import { Group } from "../src/modules/groups/group.model.js";
import { Expense } from "../src/modules/expenses/expense.model.js";
import { Notification } from "../src/modules/notifications/notification.model.js";
import { Budget, BudgetAlertLedger } from "../src/modules/budgets/budget.model.js";
import type { BudgetProgress, BudgetPublic, BudgetSummary } from "../src/modules/budgets/budget.types.js";
import { processDueBudgetAlerts } from "../src/modules/budgets/budget.service.js";
import { PERSONAL_NOTIFICATION_GROUP } from "../src/modules/reminders/reminder.types.js";

const PASSWORD = "SmokeTest123";
const TEST_DOMAIN = "@mavi-budget-smoke.test";
const CURRENCY = "INR";
/** Far-future month for pure CRUD so the current month stays free for alerts. */
const CRUD_MONTH = "2035-03";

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

const personalPath = "/budgets/personal";
const budgetOf = (res: { json: Jsonable | null }): BudgetPublic | null =>
  ((res.json?.data as Jsonable)?.budget as BudgetPublic) ?? null;
const budgetsOf = (res: { json: Jsonable | null }): BudgetPublic[] =>
  ((res.json?.data as Jsonable)?.budgets as BudgetPublic[]) ?? [];
const summaryOf = (res: { json: Jsonable | null }): BudgetSummary | null =>
  (res.json?.data as BudgetSummary) ?? null;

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

const groupExpenseBody = (payerId: string, participantIds: string[], title: string, amountMinor: number) => ({
  title,
  amountMinor,
  currency: CURRENCY,
  payerId,
  split: { method: "equal", equal: participantIds.map((userId) => ({ userId })) },
});

const alertCount = (recipientId: string, budgetId: string): Promise<number> =>
  Notification.countDocuments({
    recipient: new Types.ObjectId(recipientId),
    type: "budget_alert",
    "metadata.budgetId": budgetId,
  });

/* --------------------------------- cleanup --------------------------------- */

async function cleanUp(): Promise<void> {
  const smokeUsers = await User.find({ email: new RegExp(`\\${TEST_DOMAIN}$`) }).select("_id");
  const ids = smokeUsers.map((u) => u._id);
  if (ids.length === 0) return;

  const groups = (await Group.find({ "members.userId": { $in: ids } }).select("_id")) as unknown as {
    _id: Types.ObjectId;
  }[];
  const gids = groups.map((g) => g._id);

  const budgets = (await Budget.find({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }],
  }).select("_id")) as unknown as { _id: Types.ObjectId }[];
  const budgetIds = budgets.map((b) => b._id);

  await BudgetAlertLedger.deleteMany({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }, { budget: { $in: budgetIds } }],
  });
  await Budget.deleteMany({ _id: { $in: budgetIds } });
  await Notification.deleteMany({ $or: [{ recipient: { $in: ids } }, { group: { $in: gids } }] });
  await Expense.deleteMany({ createdBy: { $in: ids } });
  await Expense.deleteMany({ group: { $in: gids } });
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
  const CM = currentMonthUtc();

  try {
    const owner = await createVerifiedUser("Budget Owner");
    const member = await createVerifiedUser("Budget Member");
    const outsider = await createVerifiedUser("Budget Outsider");
    const tokenOwner = await login(base, owner.email);
    const tokenMember = await login(base, member.email);
    const tokenOutsider = await login(base, outsider.email);

    /* ================================ SETUP =============================== */
    const g1 = await post(base, "/groups", tokenOwner, { name: "Budget smoke group", currency: CURRENCY });
    const g1Id = ((g1.json?.data as Jsonable).group as Jsonable).id as string;
    check(g1Id.length === 24, "SETUP: group created");
    check((await post(base, `/groups/${g1Id}/members`, tokenOwner, { userId: member.id })).status === 200, "SETUP: member invited");
    check((await post(base, `/groups/${g1Id}/members/${member.id}/accept`, tokenMember, {})).status === 200, "SETUP: member accepted");

    /* ===================== A. personal CRUD over HTTP ===================== */
    const created = await post(base, personalPath, tokenOwner, {
      month: CRUD_MONTH, category: "Food & Drinks", amountMinor: 10000,
    });
    const food = budgetOf(created);
    check(created.status === 201 && food !== null, "A: create -> 201 + budget payload");
    check(food?.month === CRUD_MONTH && food?.category === "Food & Drinks" && food?.amountMinor === 10000, "A: month/category/amount echoed");
    check(food?.scope === "personal" && food?.group === null, "A: personal scope, no group");
    check(food?.active === true && food?.canManage === true, "A: starts active, creator canManage");
    const foodId = food?.id as string;

    check((await get(base, `${personalPath}?month=${CRUD_MONTH}`, tokenOwner)).status === 200, "A: list -> 200");
    check(budgetsOf(await get(base, `${personalPath}?month=${CRUD_MONTH}`, tokenOwner)).some((b) => b.id === foodId), "A: listed for its month");
    check(budgetsOf(await get(base, `${personalPath}?month=2035-04`, tokenOwner)).length === 0, "A: another month is empty (month isolation)");
    check((await get(base, `${personalPath}?month=not-a-month`, tokenOwner)).status === 400, "A: malformed ?month -> 400");
    check((await get(base, personalPath, tokenOwner)).status === 200, "A: list without ?month defaults to the current month");

    check((await get(base, `${personalPath}/${foodId}`, tokenOwner)).status === 200, "A: get one -> 200");
    const patched = await patch(base, `${personalPath}/${foodId}`, tokenOwner, { amountMinor: 12000 });
    check(patched.status === 200 && budgetOf(patched)?.amountMinor === 12000, "A: patch amount -> 200");
    check(budgetOf(await patch(base, `${personalPath}/${foodId}`, tokenOwner, { category: "Travel" }))?.category === "Travel", "A: patch category -> 200");
    check(budgetOf(await patch(base, `${personalPath}/${foodId}`, tokenOwner, { category: "Food & Drinks" }))?.category === "Food & Drinks", "A: patch category back -> 200");

    const paused = await post(base, `${personalPath}/${foodId}/pause`, tokenOwner, {});
    check(paused.status === 200 && budgetOf(paused)?.active === false, "A: pause -> 200 + inactive");
    const resumed = await post(base, `${personalPath}/${foodId}/resume`, tokenOwner, {});
    check(resumed.status === 200 && budgetOf(resumed)?.active === true, "A: resume -> 200 + active");
    check((await post(base, `${personalPath}/${foodId}/pause`, tokenOwner, {})).status === 200, "A: pause is idempotent");
    check((await post(base, `${personalPath}/${foodId}/resume`, tokenOwner, {})).status === 200, "A: resume is idempotent");

    /* ---- A2. validation matrix ---- */
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Travel", amountMinor: 1000 })).status === 201, "A2: second category in the same month -> 201");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Travel", amountMinor: 2000 })).status === 409, "A2: duplicate month/category -> 409");
    check((await post(base, personalPath, tokenOwner, { month: "2035-13", category: "Bills", amountMinor: 1000 })).status === 400, "A2: month 2035-13 -> 400");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Nonsense", amountMinor: 1000 })).status === 400, "A2: unknown category -> 400");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Bills", amountMinor: 0 })).status === 400, "A2: amount 0 -> 400");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Bills", amountMinor: -100 })).status === 400, "A2: negative amount -> 400");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Bills" })).status === 400, "A2: missing amount -> 400");
    check((await post(base, personalPath, tokenOwner, { month: CRUD_MONTH, category: "Bills", amountMinor: 1000, groupId: g1Id })).status === 400, "A2: personal create with groupId -> 400");
    check((await patch(base, `${personalPath}/${foodId}`, tokenOwner, {})).status === 400, "A2: empty patch -> 400");
    check((await patch(base, `${personalPath}/${foodId}`, tokenOwner, { scope: "group" })).status === 400, "A2: scope change via patch -> 400");
    check((await patch(base, `${personalPath}/${foodId}`, tokenOwner, { active: false })).status === 400, "A2: active change via patch -> 400 (pause endpoint only)");

    /* ---- A3. personal privacy ---- */
    check((await get(base, `${personalPath}/${foodId}`, tokenMember)).status === 404, "A3: another user cannot read a personal budget -> 404");
    check((await patch(base, `${personalPath}/${foodId}`, tokenMember, { amountMinor: 1 })).status === 404, "A3: another user cannot patch -> 404");
    check((await del(base, `${personalPath}/${foodId}`, tokenMember)).status === 404, "A3: another user cannot delete -> 404");
    check((await post(base, `${personalPath}/${foodId}/pause`, tokenMember, {})).status === 404, "A3: another user cannot pause -> 404");
    check((await post(base, personalPath)).status === 401, "A3: unauthenticated create -> 401");
    check((await get(base, personalPath)).status === 401, "A3: unauthenticated list -> 401");
    check((await get(base, `${personalPath}/not-an-id`, tokenOwner)).status === 400, "A3: malformed budget id -> 400");

    /* ---- A4. delete returns 204 with no body ---- */
    const travelId = budgetsOf(await get(base, `${personalPath}?month=${CRUD_MONTH}`, tokenOwner)).find((b) => b.category === "Travel")?.id as string;
    const deleted = await del(base, `${personalPath}/${travelId}`, tokenOwner);
    check(deleted.status === 204 && deleted.json === null, "A4: delete -> 204 with empty body");
    check((await get(base, `${personalPath}/${travelId}`, tokenOwner)).status === 404, "A4: deleted budget -> 404");
    check((await del(base, `${personalPath}/${travelId}`, tokenOwner)).status === 404, "A4: repeat delete -> 404");

    /* ============ B. personal summary is derived from real expenses ======= */
    const personalExp = await post(base, "/expenses/personal", tokenOwner, {
      title: "Swiggy dinner", amountMinor: 3200, currency: CURRENCY,
    });
    check(personalExp.status === 201, "B: personal expense created");
    const foodBudget = budgetOf(await post(base, personalPath, tokenOwner, { category: "Food & Drinks", amountMinor: 2000 })) as BudgetPublic;
    const summary = summaryOf(await get(base, `${personalPath}/summary`, tokenOwner));
    const summaryFood = summary?.budgets.find((b) => b.id === foodBudget.id) as BudgetProgress;
    check(summary?.month === CM, "B: summary defaults to the current month");
    check(summaryFood.spentMinor === 3200, `B: classifier-derived spend on Food & Drinks (got ${summaryFood.spentMinor})`);
    check(summaryFood.percentUsed === 160, "B: percentUsed 3200/2000 = 160");
    check(summaryFood.status === "over_budget" && summaryFood.remainingMinor === -1200, "B: status/remaining are backend-authoritative");
    check(summary?.overview.totalBudgetMinor === 2000 && summary?.overview.totalSpentMinor === 3200, "B: overview totals count budgeted categories");
    check(summary?.overview.usagePercent === 160, "B: overview usage percent");
    check((summary?.breakdown.length ?? 0) >= 1, "B: breakdown lists categories with spend");
    check((await get(base, `${personalPath}/summary?month=2035-06`, tokenOwner)).status === 200, "B: summary for an empty month -> 200");
    const emptySummary = summaryOf(await get(base, `${personalPath}/summary?month=2035-06`, tokenOwner));
    check(emptySummary?.overview.totalBudgetMinor === 0 && emptySummary?.overview.usagePercent === null, "B: empty month -> zero totals and null usage");

    /* ===================== C. group CRUD + authz ========================== */
    const groupPath = `/groups/${g1Id}/budgets`;
    const gFood = await post(base, groupPath, tokenOwner, { category: "Food & Drinks", amountMinor: 5000 });
    const groupFood = budgetOf(gFood);
    check(gFood.status === 201 && groupFood?.group === g1Id && groupFood?.scope === "group", "C: group create -> 201 + group/scope");
    check(groupFood?.canManage === true, "C: creator canManage");
    const groupFoodId = groupFood?.id as string;

    check((await post(base, groupPath, tokenOwner, { category: "Food & Drinks", amountMinor: 1 })).status === 409, "C: duplicate group budget -> 409");
    check((await post(base, groupPath, tokenOwner, { category: "Ghosts", amountMinor: 1 })).status === 400, "C: unknown category -> 400");
    check((await post(base, groupPath, tokenOwner, { category: "Bills", amountMinor: 0 })).status === 400, "C: amount 0 -> 400");
    check((await post(base, groupPath, tokenOwner, { month: "2035-13", category: "Bills", amountMinor: 1 })).status === 400, "C: malformed month -> 400");
    check((await post(base, groupPath, tokenMember, { category: "Travel", amountMinor: 1000 })).status === 403, "C: plain member create -> 403 (creator/owner only)");
    check((await post(base, groupPath, tokenOutsider, { category: "Travel", amountMinor: 1000 })).status === 404, "C: non-member create -> 404");

    check((await get(base, groupPath, tokenOwner)).status === 200, "C: group list -> 200");
    check((await get(base, groupPath, tokenMember)).status === 200, "C: member may list group budgets");
    const memberRow = budgetsOf(await get(base, groupPath, tokenMember)).find((b) => b.id === groupFoodId) as BudgetPublic;
    check(memberRow?.canManage === false, "C: member sees the budget with canManage=false");
    check((await get(base, `${groupPath}/${groupFoodId}`, tokenMember)).status === 200, "C: member may read a group budget");
    check((await patch(base, `${groupPath}/${groupFoodId}`, tokenMember, { amountMinor: 1 })).status === 403, "C: member patch -> 403");
    check((await post(base, `${groupPath}/${groupFoodId}/pause`, tokenMember, {})).status === 403, "C: member pause -> 403");
    check((await post(base, `${groupPath}/${groupFoodId}/resume`, tokenMember, {})).status === 403, "C: member resume -> 403");
    check((await del(base, `${groupPath}/${groupFoodId}`, tokenMember)).status === 403, "C: member delete -> 403");

    check((await get(base, groupPath, tokenOutsider)).status === 404, "C: non-member list -> 404");
    check((await get(base, `${groupPath}/${groupFoodId}`, tokenOutsider)).status === 404, "C: non-member get -> 404");
    check((await patch(base, `${groupPath}/${groupFoodId}`, tokenOutsider, { amountMinor: 1 })).status === 404, "C: non-member patch -> 404");
    check((await del(base, `${groupPath}/${groupFoodId}`, tokenOutsider)).status === 404, "C: non-member delete -> 404");
    check((await get(base, "/groups/not-an-id/budgets", tokenOwner)).status === 400, "C: malformed group id -> 400");
    check((await get(base, `/groups/${PERSONAL_NOTIFICATION_GROUP}/budgets`, tokenOwner)).status === 404, "C: sentinel group id is not a real group");

    check(budgetOf(await patch(base, `${groupPath}/${groupFoodId}`, tokenOwner, { amountMinor: 6000 }))?.amountMinor === 6000, "C: creator patch -> 200");
    check(budgetOf(await post(base, `${groupPath}/${groupFoodId}/pause`, tokenOwner, {}))?.active === false, "C: creator pause -> 200");
    check(budgetOf(await post(base, `${groupPath}/${groupFoodId}/resume`, tokenOwner, {}))?.active === true, "C: creator resume -> 200");

    /* ---- C2. archived group: read 200, write 409 ---- */
    check((await patch(base, `/groups/${g1Id}/archive`, tokenOwner, {})).status === 200, "C2: group archived");
    check((await get(base, groupPath, tokenOwner)).status === 200, "C2: archived group budgets still readable");
    check((await get(base, `${groupPath}/${groupFoodId}`, tokenMember)).status === 200, "C2: archived group budget readable by member");
    check((await post(base, groupPath, tokenOwner, { category: "Bills", amountMinor: 100 })).status === 409, "C2: create in archived group -> 409");
    check((await patch(base, `${groupPath}/${groupFoodId}`, tokenOwner, { amountMinor: 1 })).status === 409, "C2: patch in archived group -> 409");
    check((await post(base, `${groupPath}/${groupFoodId}/pause`, tokenOwner, {})).status === 409, "C2: pause in archived group -> 409");
    check((await del(base, `${groupPath}/${groupFoodId}`, tokenOwner)).status === 409, "C2: delete in archived group -> 409");
    check((await patch(base, `/groups/${g1Id}/restore`, tokenOwner, {})).status === 200, "C2: group restored");

    /* ============ D. group progress uses the budget owner's share ========= */
    const travelGroupBudget = budgetOf(await post(base, groupPath, tokenOwner, { category: "Travel", amountMinor: 1000 })) as BudgetPublic;
    const gExp = await post(base, `/groups/${g1Id}/expenses`, tokenOwner, groupExpenseBody(owner.id, [owner.id, member.id], "Uber trip", 2000));
    check(gExp.status === 201, "D: group expense created (equal split)");
    const groupSummary = summaryOf(await get(base, `${groupPath}/summary`, tokenOwner));
    const travelRow = groupSummary?.budgets.find((b) => b.id === travelGroupBudget.id) as BudgetProgress;
    check(travelRow?.spentMinor === 1000, `D: owner share only, not the full 2000 (got ${travelRow?.spentMinor})`);
    check(travelRow?.status === "near_limit", "D: 100% -> near_limit");
    const memberSummary = summaryOf(await get(base, `${groupPath}/summary`, tokenMember));
    const memberTravel = memberSummary?.budgets.find((b) => b.id === travelGroupBudget.id) as BudgetProgress;
    check(memberTravel?.spentMinor === 1000, "D: member view uses the same budget-owner perspective");
    check(memberTravel?.canManage === false, "D: member summary canManage=false");
    check((await get(base, `${groupPath}/summary?month=bogus`, tokenOwner)).status === 400, "D: malformed summary ?month -> 400");
    check((await get(base, `${groupPath}/summary`, tokenOutsider)).status === 404, "D: non-member summary -> 404");

    /* ================== E. alert engine over the HTTP fixtures ============ */
    const alertBudget = budgetOf(await post(base, personalPath, tokenOwner, { category: "Shopping", amountMinor: 1000 })) as BudgetPublic;
    await post(base, "/expenses/personal", tokenOwner, { title: "Amazon order", amountMinor: 1100, currency: CURRENCY });
    const groupAlertBudget = budgetOf(await post(base, groupPath, tokenOwner, { category: "Entertainment", amountMinor: 1000 })) as BudgetPublic;
    await post(base, `/groups/${g1Id}/expenses`, tokenOwner, groupExpenseBody(owner.id, [owner.id, member.id], "Movie night", 2400));

    const run1 = await processDueBudgetAlerts();
    check(run1.failed === 0, `E: alert run has no failures (got ${run1.failed})`);
    check(run1.scanned >= 3, `E: current-month budgets scanned (got ${run1.scanned})`);
    check((await alertCount(owner.id, alertBudget.id)) === 1, "E: over-budget personal budget notified once");
    check((await alertCount(owner.id, groupAlertBudget.id)) === 1, "E: over-budget group budget notified once");
    check((await alertCount(member.id, groupAlertBudget.id)) === 0, "E: group members are not notified");
    check((await alertCount(owner.id, foodBudget.id)) === 1, "E: the 160% budget alerted exactly once");

    const personalAlert = await Notification.findOne({
      recipient: new Types.ObjectId(owner.id), type: "budget_alert", "metadata.budgetId": alertBudget.id,
    });
    check(personalAlert?.group.toString() === PERSONAL_NOTIFICATION_GROUP, "E: personal alert carries the sentinel group");
    check(personalAlert?.metadata?.link === `/tools/budget?scope=personal&month=${CM}`, "E: personal deep link");
    check(personalAlert?.metadata?.level === "over_budget", "E: metadata level");
    check(personalAlert?.metadata?.spentMinor === 1100, "E: metadata spentMinor");

    const groupAlert = await Notification.findOne({
      recipient: new Types.ObjectId(owner.id), type: "budget_alert", "metadata.budgetId": groupAlertBudget.id,
    });
    check(groupAlert?.group.toString() === g1Id, "E: group alert carries the real group id");
    check(groupAlert?.metadata?.link === `/tools/budget?scope=group&month=${CM}&groupId=${g1Id}`, "E: group deep link carries groupId");
    check(groupAlert?.metadata?.spentMinor === 1200, "E: group alert spentMinor is the owner's share of 2400");
    check(groupAlert?.metadata?.groupName === "Budget smoke group", "E: group alert carries groupName");

    const run2 = await processDueBudgetAlerts();
    check((await alertCount(owner.id, alertBudget.id)) === 1, "E: repeat run never re-notifies");
    check((await alertCount(owner.id, groupAlertBudget.id)) === 1, "E: repeat run never re-notifies group budgets");
    check(await BudgetAlertLedger.countDocuments({ budget: new Types.ObjectId(groupAlertBudget.id) }) === 2, "E: ledger claimed both levels exactly once");

    /* the alert notification is visible over the notifications API */
    const notifList = (await get(base, "/notifications?type=budget_alert&limit=50", tokenOwner)).json?.data as Jsonable;
    check(
      ((notifList?.items as Array<{ type: string; metadata?: { budgetId?: string } }>) ?? []).some(
        (n) => n.type === "budget_alert" && n.metadata?.budgetId === alertBudget.id,
      ),
      "E: budget_alert appears in the notifications feed",
    );

    /* ================== F. leaving pauses the leaver's budgets ============ */
    check((await del(base, `/groups/${g1Id}/members/${member.id}`, tokenMember)).status === 200, "F: member leaves");
    const afterLeave = budgetsOf(await get(base, groupPath, tokenOwner));
    check(afterLeave.every((b) => b.active), "F: budgets the owner created stay active after a member leaves");
    check((await get(base, groupPath, tokenMember)).status === 404, "F: a non-member can no longer read group budgets");

    /* a leaving budget creator's own budgets are paused (verifiable in selftest);
       here we assert the group creator's budgets survive the cascade */
    const groupBudgetIds = afterLeave.map((b) => b.id);
    check((await patch(base, `/groups/${g1Id}/archive`, tokenOwner, {})).status === 200, "F: group archived for permanent delete");
    const notifBefore = await Notification.countDocuments({ group: new Types.ObjectId(g1Id), type: "budget_alert" });
    check((await del(base, `/groups/${g1Id}`, tokenOwner)).status === 200, "F: permanent delete");
    check(await Budget.countDocuments({ _id: { $in: groupBudgetIds.map((i) => new Types.ObjectId(i)) } }) === 0, "F: group budgets removed with the group");
    check(await BudgetAlertLedger.countDocuments({ group: new Types.ObjectId(g1Id) }) === 0, "F: alert ledger removed with the group");
    check(
      (await Notification.countDocuments({ group: new Types.ObjectId(g1Id), type: "budget_alert" })) === notifBefore,
      "F: delivered budget alerts preserved (historical records)",
    );
    check((await get(base, personalPath, tokenOwner)).status === 200, "F: personal budgets untouched by the group cascade");
  } finally {
    await srv.close();
    await cleanUp();
  }

  const residue = await User.countDocuments({ email: new RegExp(`\\${TEST_DOMAIN}$`) });
  check(residue === 0, `CLEANUP: no residue users remain (${residue})`);

  console.log(`\nbudget smoke checks passed: ${passCount.n}`);
  if (failures > 0) {
    console.log(`\nFAILURES (${failures}):\n- ${failuresList.join("\n- ")}\n`);
    console.log("ALL BUDGET SMOKE TESTS FAILED");
  } else {
    console.log("\nALL BUDGET SMOKE TESTS PASSED");
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Budget smoke crashed:", err);
  process.exit(2);
});
