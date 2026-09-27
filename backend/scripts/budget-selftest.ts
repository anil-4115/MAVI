/**
 * Phase 5 Budget Planner self-test.
 *
 * Part 1 is pure/offline (validation, thresholds, month math, share parity,
 * alert-level rules, schema index definitions, notification catalogue).
 * Part 2 connects to the configured MongoDB and exercises the budget service
 * directly (uniqueness, spend derivation, summaries, authz, pause semantics,
 * the alert engine, and group lifecycle hooks). The HTTP surface is covered
 * end to end by scripts/budget-smoke.ts.
 *
 *   npx tsx scripts/budget-selftest.ts
 */
import mongoose, { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/database.js";
import { User } from "../src/modules/auth/auth.model.js";
import { Group, type GroupDocument } from "../src/modules/groups/group.model.js";
import { Expense } from "../src/modules/expenses/expense.model.js";
import { Notification } from "../src/modules/notifications/notification.model.js";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/notification.types.js";
import { PERSONAL_NOTIFICATION_GROUP } from "../src/modules/reminders/reminder.types.js";
import { currentMonthUtc, shiftMonth } from "../src/modules/analytics/analytics.service.js";
import { SPENDING_CATEGORIES } from "../src/modules/analytics/analytics.types.js";
import { ApiError } from "../src/utils/ApiError.js";
import { Budget, BudgetAlertLedger } from "../src/modules/budgets/budget.model.js";
import {
  APPROACH_PERCENT,
  NEAR_LIMIT_PERCENT,
  alertLevel,
  budgetLink,
  budgetStatus,
  buildBudgetAlertContent,
  isValidMonth,
  levelsUpTo,
  monthRange,
  percentAllocatedOf,
  percentUsedOf,
  round1,
  shareForUser,
  usagePercentOf,
  utcMonthOf,
} from "../src/modules/budgets/budget.logic.js";
import {
  validateCreateBudget,
  validateMonthQuery,
  validateUpdateBudget,
} from "../src/modules/budgets/budget.validation.js";
import {
  createGroupBudget,
  createPersonalBudget,
  deleteGroupBudget,
  deleteGroupBudgetData,
  deletePersonalBudget,
  getGroupBudget,
  getPersonalBudget,
  listGroupBudgets,
  listPersonalBudgets,
  pauseBudgetsForLeavingMember,
  processDueBudgetAlerts,
  setGroupBudgetActive,
  setPersonalBudgetActive,
  summarizeGroup,
  summarizePersonal,
  updateGroupBudget,
  updatePersonalBudget,
} from "../src/modules/budgets/budget.service.js";

const PASSWORD = "BudgetSelf123";
const TEST_DOMAIN = "@mavi-budget-self.test";
const TEST_DOMAIN_RE = new RegExp(`\\${TEST_DOMAIN}$`);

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

const eq = (actual: unknown, expected: unknown, label: string): void => {
  check(actual === expected, `${label} (expected ${String(expected)}, got ${String(actual)})`);
};

const expectError = async (
  fn: () => Promise<unknown>,
  status: number,
  label: string,
): Promise<void> => {
  try {
    await fn();
    check(false, `${label} (expected ApiError ${status}, but resolved)`);
  } catch (err) {
    check(
      err instanceof ApiError && err.statusCode === status,
      `${label} -> ApiError ${status} (got ${err instanceof ApiError ? `${err.statusCode}` : String(err)})`,
    );
  }
};

/* ========================================================================== */
/* Part 1 — pure/offline                                                      */
/* ========================================================================== */

/* ------------------------------ 1. validation ----------------------------- */
{
  const created = validateCreateBudget(
    { category: "Travel", amountMinor: 50000 },
    "personal",
    "2025-01",
  );
  eq(created.month, "2025-01", "validate: create defaults to the fallback month");
  eq(created.category, "Travel", "validate: category accepted");
  eq(created.amountMinor, 50000, "validate: amountMinor accepted");

  eq(validateCreateBudget({ month: "2026-07", category: "Bills", amountMinor: 1 }, "personal", "2025-01").month, "2026-07", "validate: explicit month accepted");

  await expectError(async () => validateCreateBudget({ month: "2026-13", category: "Bills", amountMinor: 1 }, "personal", "2025-01"), 400, "validate: month 2026-13 -> 400");
  await expectError(async () => validateCreateBudget({ month: "26-01", category: "Bills", amountMinor: 1 }, "personal", "2025-01"), 400, "validate: month 26-01 -> 400");
  await expectError(async () => validateCreateBudget({ category: "Food", amountMinor: 1 }, "personal", "2025-01"), 400, "validate: non-catalogue category -> 400");
  await expectError(async () => validateCreateBudget({ category: "Bills", amountMinor: 0 }, "personal", "2025-01"), 400, "validate: amount 0 -> 400");
  await expectError(async () => validateCreateBudget({ category: "Bills", amountMinor: -5 }, "personal", "2025-01"), 400, "validate: negative amount -> 400");
  await expectError(async () => validateCreateBudget({ category: "Bills", amountMinor: 1.5 }, "personal", "2025-01"), 400, "validate: fractional amount -> 400");
  await expectError(async () => validateCreateBudget({ category: "Bills", amountMinor: "500" }, "personal", "2025-01"), 400, "validate: string amount -> 400");
  await expectError(async () => validateCreateBudget({ groupId: "abc", category: "Bills", amountMinor: 100 }, "personal", "2025-01"), 400, "validate: personal + groupId -> 400");

  const updated = validateUpdateBudget({ amountMinor: 25000 }, "2025-01");
  eq(updated.amountMinor, 25000, "validate: update amount accepted");
  eq(validateUpdateBudget({ month: "2026-03", category: "Others" }, "2025-01").month, "2026-03", "validate: update month accepted");
  await expectError(async () => validateUpdateBudget({}, "2025-01"), 400, "validate: empty update -> 400");
  await expectError(async () => validateUpdateBudget({ scope: "group" }, "2025-01"), 400, "validate: scope change -> 400");
  await expectError(async () => validateUpdateBudget({ active: false }, "2025-01"), 400, "validate: active change via PATCH -> 400");

  eq(validateMonthQuery(undefined, "2025-01"), "2025-01", "validate: month query missing -> fallback");
  eq(validateMonthQuery("", "2025-01"), "2025-01", "validate: month query empty -> fallback");
  eq(validateMonthQuery("2026-12", "2025-01"), "2026-12", "validate: month query valid");
  await expectError(async () => validateMonthQuery("2026-1", "2025-01"), 400, "validate: month query malformed -> 400");
}

/* ------------------------------ 2. thresholds ----------------------------- */
{
  eq(APPROACH_PERCENT, 75, "thresholds: approach at 75");
  eq(NEAR_LIMIT_PERCENT, 90, "thresholds: near-limit at 90");

  eq(budgetStatus(749, 1000), "healthy", "status: 74.9% healthy");
  eq(budgetStatus(750, 1000), "approaching", "status: 75% exactly approaching");
  eq(budgetStatus(899, 1000), "approaching", "status: 89.9% approaching");
  eq(budgetStatus(900, 1000), "near_limit", "status: 90% exactly near_limit");
  eq(budgetStatus(1000, 1000), "near_limit", "status: 100% exactly near_limit");
  eq(budgetStatus(1001, 1000), "over_budget", "status: 100.1% over_budget (strictly greater)");
  eq(budgetStatus(0, 1), "healthy", "status: zero spend healthy");

  eq(percentUsedOf(875, 1000), 87.5, "percent: one decimal");
  eq(percentUsedOf(900, 1000), 90, "percent: integer stays exact");
  eq(percentUsedOf(1, 3), 33.3, "percent: rounds to one decimal");

  eq(alertLevel(0, 1000), null, "alert: no spend -> no level");
  eq(alertLevel(899, 1000), null, "alert: 89.9% -> null");
  eq(alertLevel(900, 1000), "near_limit", "alert: 90% -> near_limit");
  eq(alertLevel(1000, 1000), "near_limit", "alert: 100% -> near_limit");
  eq(alertLevel(1001, 1000), "over_budget", "alert: strictly over -> over_budget");

  eq(JSON.stringify(levelsUpTo("near_limit")), JSON.stringify(["near_limit"]), "levels: near_limit -> [near_limit]");
  eq(JSON.stringify(levelsUpTo("over_budget")), JSON.stringify(["near_limit", "over_budget"]), "levels: over_budget -> both levels");

  eq(usagePercentOf(0, 0), null, "usage: no budget -> null (never fabricated)");
  eq(usagePercentOf(5000, 10000), 50, "usage: half");
  eq(percentAllocatedOf(2500, 10000), 25, "allocation: quarter");
  eq(percentAllocatedOf(2500, 0), 0, "allocation: zero total -> 0");
  eq(round1(33.333), 33.3, "round1: one decimal");
}

/* ------------------------------ 3. month math ----------------------------- */
{
  check(isValidMonth("2026-09") && isValidMonth("2026-12"), "month: valid keys accepted");
  check(!isValidMonth("2026-13") && !isValidMonth("2026-00") && !isValidMonth("26-09") && !isValidMonth("202609"), "month: invalid keys rejected");

  const feb = monthRange("2026-02");
  eq(feb.start.toISOString(), "2026-02-01T00:00:00.000Z", "monthRange: February start");
  eq(feb.end.toISOString(), "2026-03-01T00:00:00.000Z", "monthRange: February end (half-open)");

  const dec = monthRange("2026-12");
  eq(dec.end.toISOString(), "2027-01-01T00:00:00.000Z", "monthRange: December rolls into next year");

  eq(utcMonthOf(new Date("2026-09-27T23:59:59.999Z")), "2026-09", "utcMonthOf: UTC month key");
  eq(utcMonthOf(new Date("2026-10-01T00:00:00.000Z")), "2026-10", "utcMonthOf: month boundary is UTC");
  eq(shiftMonth("2026-01", 1), "2025-12", "shiftMonth: previous month across year boundary (shifts backwards)");
  eq(shiftMonth("2026-01", -1), "2026-02", "shiftMonth: negative count shifts forward");
}

/* --------------------------- 4. share parity ------------------------------ */
{
  const uid = (id: string): { toString(): string } => ({ toString: () => id });
  const expense = {
    participantShares: [
      { userId: uid("u1"), amountMinor: 4500 },
      { userId: uid("u2"), amountMinor: 5500 },
    ],
  };
  eq(shareForUser(expense, "u1"), 4500, "share: finds the participant entry");
  eq(shareForUser({ participantShares: [] }, "u1"), null, "share: empty shares -> null (row skipped)");
  eq(shareForUser({}, "u1"), null, "share: missing shares -> null");
  eq(shareForUser({ participantShares: null }, "u1"), null, "share: null shares -> null");
}

/* ---------------------- 5. alert content + deep links --------------------- */
{
  eq(budgetLink("personal", "2026-09"), "/tools/budget?scope=personal&month=2026-09", "link: personal");
  eq(budgetLink("group", "2026-09", "abc123"), "/tools/budget?scope=group&month=2026-09&groupId=abc123", "link: group carries groupId");

  const near = buildBudgetAlertContent({ category: "Food & Drinks", level: "near_limit", spentMinor: 90000, limitMinor: 100000, month: "2026-09" });
  check(near.title.includes("Food & Drinks") && near.title.includes("near limit"), "content: near title names the category");
  check(near.message.includes("2026-09") && near.message.includes("900.00") && near.message.includes("1,000.00"), "content: near message carries month + amounts");

  const over = buildBudgetAlertContent({ category: "Travel", level: "over_budget", spentMinor: 110000, limitMinor: 100000, month: "2026-09" });
  check(over.title.includes("Travel") && over.title.includes("exceeded"), "content: over title names the category");
  check(over.message.includes("1,100.00") && over.message.includes("1,000.00"), "content: over message carries amounts");
}

/* ------------------- 6. catalogues + schema index definitions -------------- */
{
  eq(NOTIFICATION_TYPES.length, 12, "catalogue: exactly 12 notification types");
  check((NOTIFICATION_TYPES as readonly string[]).includes("budget_alert"), "catalogue: budget_alert registered");
  eq(PERSONAL_NOTIFICATION_GROUP.length, 24, "sentinel: 24-char ObjectId string");
  eq(SPENDING_CATEGORIES.length, 6, "catalogue: 6 spending categories");

  const budgetIndexes = Budget.schema.indexes();
  const personalUnique = budgetIndexes.find(
    ([keys, options]) =>
      (options as { unique?: boolean; partialFilterExpression?: Record<string, unknown> })?.unique === true &&
      (options as { partialFilterExpression?: Record<string, unknown> })?.partialFilterExpression?.scope === "personal",
  );
  check(personalUnique !== undefined, "schema: personal partial unique index declared");
  eq(JSON.stringify(Object.keys(personalUnique?.[0] ?? {})), JSON.stringify(["owner", "month", "category"]), "schema: personal unique key is owner+month+category");

  const groupUnique = budgetIndexes.find(
    ([keys, options]) =>
      (options as { unique?: boolean; partialFilterExpression?: Record<string, unknown> })?.unique === true &&
      (options as { partialFilterExpression?: Record<string, unknown> })?.partialFilterExpression?.scope === "group",
  );
  check(groupUnique !== undefined, "schema: group partial unique index declared");
  eq(JSON.stringify(Object.keys(groupUnique?.[0] ?? {})), JSON.stringify(["group", "month", "category"]), "schema: group unique key is group+month+category");

  const ledgerUnique = BudgetAlertLedger.schema.indexes().find(
    ([keys, options]) => (options as { unique?: boolean })?.unique === true,
  );
  eq(
    JSON.stringify(Object.keys(ledgerUnique?.[0] ?? {})),
    JSON.stringify(["owner", "scope", "group", "month", "category", "level"]),
    "schema: ledger unique natural key",
  );
}

/* ========================================================================== */
/* Part 2 — live database (service level)                                     */
/* ========================================================================== */

const trackedBudgetIds: Types.ObjectId[] = [];
const trackedExpenseIds: Types.ObjectId[] = [];

async function createTestUser(name: string): Promise<string> {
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
  return created._id.toString();
}

const makeExpense = async (opts: {
  group?: string | null;
  createdBy: string;
  title: string;
  amountMinor: number;
  expenseDate: Date;
  shares: { userId: string; amountMinor: number }[];
  voided?: boolean;
}): Promise<string> => {
  const doc = await Expense.create({
    group: opts.group ? new Types.ObjectId(opts.group) : null,
    createdBy: new Types.ObjectId(opts.createdBy),
    title: opts.title,
    amountMinor: opts.amountMinor,
    currency: "INR",
    expenseDate: opts.expenseDate,
    payerId: new Types.ObjectId(opts.createdBy),
    splitMethod: "equal",
    splitInput: null,
    participantShares: opts.shares.map((s) => ({
      userId: new Types.ObjectId(s.userId),
      amountMinor: s.amountMinor,
    })),
    attachment: null,
    voided: opts.voided ?? false,
    voidedAt: null,
    voidedBy: null,
  });
  trackedExpenseIds.push(doc._id);
  return doc._id.toString();
};

const personalBudget = async (
  ownerId: string,
  month: string,
  category: (typeof SPENDING_CATEGORIES)[number],
  amountMinor: number,
): Promise<string> => {
  const result = await createPersonalBudget(ownerId, { month, category, amountMinor });
  trackedBudgetIds.push(new Types.ObjectId(result.id));
  return result.id;
};

const groupBudget = async (
  groupId: string,
  actorId: string,
  month: string,
  category: (typeof SPENDING_CATEGORIES)[number],
  amountMinor: number,
): Promise<string> => {
  const result = await createGroupBudget(groupId, actorId, { month, category, amountMinor });
  trackedBudgetIds.push(new Types.ObjectId(result.id));
  return result.id;
};

const ledgerCount = (budgetId: string): Promise<number> =>
  BudgetAlertLedger.countDocuments({ budget: new Types.ObjectId(budgetId) });

const alertCount = (recipientId: string, budgetId: string): Promise<number> =>
  Notification.countDocuments({
    recipient: new Types.ObjectId(recipientId),
    type: "budget_alert",
    "metadata.budgetId": budgetId,
  });

async function cleanUp(): Promise<void> {
  const users = await User.find({ email: TEST_DOMAIN_RE }).select("_id");
  const ids = users.map((u) => u._id);
  const groups = (await Group.find({ "members.userId": { $in: ids } }).select("_id")) as unknown as {
    _id: Types.ObjectId;
  }[];
  const gids = groups.map((g) => g._id);

  await BudgetAlertLedger.deleteMany({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }, { budget: { $in: trackedBudgetIds } }],
  });
  await Budget.deleteMany({
    $or: [{ owner: { $in: ids } }, { group: { $in: gids } }, { _id: { $in: trackedBudgetIds } }],
  });
  await Notification.deleteMany({ $or: [{ recipient: { $in: ids } }, { group: { $in: gids } }] });
  await Expense.deleteMany({
    $or: [{ createdBy: { $in: ids } }, { group: { $in: gids } }, { _id: { $in: trackedExpenseIds } }],
  });
  await Group.deleteMany({ $or: [{ _id: { $in: gids } }, { createdBy: { $in: ids } }] });
  await User.deleteMany({ _id: { $in: ids } });
}

async function runPart2(): Promise<void> {
  await connectDatabase();

  try {
    const owner = await createTestUser("Budget Owner");
    const member = await createTestUser("Budget Member");
    const outsider = await createTestUser("Budget Outsider");
    const ghost = await createTestUser("Budget Ghost");
    const ownerOid = new Types.ObjectId(owner);
    const memberOid = new Types.ObjectId(member);

    const g1 = (await Group.create({
      name: "Budget selftest group",
      currency: "INR",
      createdBy: ownerOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: memberOid, role: "member", status: "active", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g1Id = g1._id.toString();

    const g2 = (await Group.create({
      name: "Budget selftest archived group",
      currency: "INR",
      createdBy: ownerOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: memberOid, role: "member", status: "active", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g2Id = g2._id.toString();

    const M_SUMMARY = "2025-11";
    const M_GROUP = "2025-10";
    const M_PAUSE = "2025-09";
    const M_LIFECYCLE = "2025-12";
    const M_NOW = currentMonthUtc();
    const d = (iso: string): Date => new Date(iso);

    /* ---------------------- DB-1. uniqueness ---------------------- */
    await personalBudget(owner, M_SUMMARY, "Food & Drinks", 10000);
    await expectError(
      () => createPersonalBudget(owner, { month: M_SUMMARY, category: "Food & Drinks", amountMinor: 5000 }),
      409,
      "DB1: duplicate personal budget -> 409",
    );
    await personalBudget(owner, M_SUMMARY, "Travel", 4000);
    check(true, "DB1: same owner/month, different category allowed");

    await groupBudget(g1Id, owner, M_SUMMARY, "Food & Drinks", 8000);
    check(true, "DB1: group budget coexists with same owner/month/category personal budget (cross-scope)");
    await expectError(
      () => createGroupBudget(g1Id, owner, { month: M_SUMMARY, category: "Food & Drinks", amountMinor: 1 }),
      409,
      "DB1: duplicate group budget in same group -> 409",
    );
    await groupBudget(g2Id, owner, M_SUMMARY, "Food & Drinks", 7000);
    check(true, "DB1: same month/category allowed in a different group");

    /* ---------------- DB-2. personal spend + summary (M_SUMMARY) ------------ */
    await makeExpense({
      createdBy: owner, title: "Swiggy dinner", amountMinor: 5000,
      expenseDate: d("2025-11-05T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 5000 }],
    });
    await makeExpense({
      createdBy: owner, title: "Uber ride", amountMinor: 3000,
      expenseDate: d("2025-11-12T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 3000 }],
    });
    await makeExpense({
      createdBy: owner, title: "Electricity bill", amountMinor: 2700,
      expenseDate: d("2025-11-20T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 2700 }],
    });
    await makeExpense({
      createdBy: owner, title: "Movie night", amountMinor: 400,
      expenseDate: d("2025-11-22T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 400 }],
    });
    // Excluded fixtures: voided, out-of-month, and another user's personal spend.
    await makeExpense({
      createdBy: owner, title: "Swiggy dinner", amountMinor: 9999,
      expenseDate: d("2025-11-08T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 9999 }],
      voided: true,
    });
    await makeExpense({
      createdBy: owner, title: "Uber ride", amountMinor: 6000,
      expenseDate: d("2025-12-05T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 6000 }],
    });
    await makeExpense({
      createdBy: member, title: "Swiggy dinner", amountMinor: 8888,
      expenseDate: d("2025-11-09T12:00:00.000Z"),
      shares: [{ userId: member, amountMinor: 8888 }],
    });

    await personalBudget(owner, M_SUMMARY, "Bills", 3000);

    const summary = await summarizePersonal(owner, M_SUMMARY);
    eq(summary.budgets.length, 3, "DB2: three budgets in the summary");
    eq(summary.overview.totalBudgetMinor, 17000, "DB2: overview total budgeted");
    eq(summary.overview.totalSpentMinor, 10700, "DB2: overview spent counts budgeted categories only (5000+3000+2700)");
    eq(summary.overview.remainingMinor, 6300, "DB2: remaining = budgeted - spent");
    eq(summary.overview.usagePercent, 62.9, "DB2: usage percent rounded to one decimal");
    eq(summary.overview.budgetCount, 3, "DB2: budget count");

    const food = summary.budgets.find((b) => b.category === "Food & Drinks");
    eq(food?.spentMinor, 5000, "DB2: Food spent excludes voided/foreign/out-of-month rows");
    eq(food?.status, "healthy", "DB2: Food 50% healthy");
    const travel = summary.budgets.find((b) => b.category === "Travel");
    eq(travel?.spentMinor, 3000, "DB2: Travel spent");
    eq(travel?.status, "approaching", "DB2: Travel exactly 75% -> approaching");
    eq(travel?.remainingMinor, 1000, "DB2: Travel remaining");
    const bills = summary.budgets.find((b) => b.category === "Bills");
    eq(bills?.spentMinor, 2700, "DB2: Bills spent");
    eq(bills?.status, "near_limit", "DB2: Bills exactly 90% -> near_limit");

    eq(summary.breakdown.length, 4, "DB2: breakdown lists budgeted AND unbudgeted categories");
    eq(summary.breakdown[0]?.category, "Food & Drinks", "DB2: breakdown sorted desc");
    eq(summary.breakdown[0]?.spentMinor, 5000, "DB2: breakdown first amount");
    eq(summary.breakdown[3]?.category, "Entertainment", "DB2: unbudgeted Entertainment appears in breakdown");
    eq(summary.breakdown[3]?.spentMinor, 400, "DB2: unbudgeted amount");

    eq(summary.allocation.length, 3, "DB2: allocation covers budgeted categories only");
    eq(summary.allocation[0]?.category, "Food & Drinks", "DB2: allocation sorted by amount desc");
    eq(summary.allocation[0]?.percentAllocated, 58.8, "DB2: allocation percent");
    const allocSum = summary.allocation.reduce((s, a) => s + a.percentAllocated, 0);
    check(Math.abs(allocSum - 100) <= 0.2, `DB2: allocation percents sum to ~100 (got ${allocSum})`);

    const empty = await summarizePersonal(owner, "2025-08");
    eq(empty.budgets.length, 0, "DB2: empty month -> no budgets");
    eq(empty.overview.totalBudgetMinor, 0, "DB2: empty month -> 0 budgeted");
    eq(empty.overview.totalSpentMinor, 0, "DB2: empty month -> 0 spent");
    eq(empty.overview.usagePercent, null, "DB2: empty month -> usagePercent null (no fabricated numbers)");
    eq(empty.breakdown.length, 0, "DB2: empty month -> empty breakdown");
    eq(empty.allocation.length, 0, "DB2: empty month -> empty allocation");

    const list = await listPersonalBudgets(owner, M_SUMMARY);
    eq(list.length, 3, "DB2: listPersonalBudgets returns the month's budgets");

    /* ---------------------- DB-3. group authz ---------------------- */
    const g1FoodBudget = (await Budget.findOne({
      group: g1._id, month: M_SUMMARY, category: "Food & Drinks",
    })) as unknown as { _id: Types.ObjectId } | null;
    const g1FoodId = g1FoodBudget?._id.toString() ?? "";
    check(g1FoodId.length === 24, "DB3: group budget located");

    await expectError(() => listGroupBudgets(g1Id, outsider, M_SUMMARY), 404, "DB3: outsider list -> 404 (no existence leak)");
    await expectError(() => getGroupBudget(g1Id, g1FoodId, outsider), 404, "DB3: outsider get -> 404");

    const memberView = await getGroupBudget(g1Id, g1FoodId, member);
    eq(memberView.canManage, false, "DB3: plain member reads with canManage=false");
    eq(memberView.spentMinor, 0, "DB3: group budget spent 0 in M_SUMMARY (group expense is in M_GROUP)");
    eq(memberView.active, true, "DB3: budget active");

    await expectError(() => updateGroupBudget(g1Id, g1FoodId, member, { amountMinor: 1 }), 403, "DB3: member update -> 403");
    await expectError(() => setGroupBudgetActive(g1Id, g1FoodId, member, false), 403, "DB3: member pause -> 403");
    await expectError(() => deleteGroupBudget(g1Id, g1FoodId, member), 403, "DB3: member delete -> 403");
    await expectError(
      () => createGroupBudget(g1Id, member, { month: M_SUMMARY, category: "Travel", amountMinor: 100 }),
      403,
      "DB3: member create -> 403 (creator/owner only)",
    );

    const ownerUpdate = await updateGroupBudget(g1Id, g1FoodId, owner, { amountMinor: 9000 });
    eq(ownerUpdate.amountMinor, 9000, "DB3: creator updates amount");
    await updateGroupBudget(g1Id, g1FoodId, owner, { amountMinor: 8000 });

    // Personal ownership isolation.
    const ownerTravelId = await personalBudgetId(owner, M_SUMMARY, "Travel");
    await expectError(() => getPersonalBudget(member, ownerTravelId), 404, "DB3: foreign personal budget get -> 404");
    await expectError(() => updatePersonalBudget(member, ownerTravelId, { amountMinor: 1 }), 404, "DB3: foreign personal update -> 404");

    // Archived group: reads 200, writes 409.
    const g2Travel = await groupBudget(g2Id, owner, M_SUMMARY, "Travel", 2500);
    g2.archived = true;
    await g2.save();
    await expectError(() => createGroupBudget(g2Id, owner, { month: M_SUMMARY, category: "Bills", amountMinor: 100 }), 409, "DB3: archived create -> 409");
    await expectError(() => updateGroupBudget(g2Id, g2Travel, owner, { amountMinor: 1 }), 409, "DB3: archived update -> 409");
    await expectError(() => setGroupBudgetActive(g2Id, g2Travel, owner, false), 409, "DB3: archived pause -> 409");
    const archivedRead = await getGroupBudget(g2Id, g2Travel, member);
    eq(archivedRead.amountMinor, 2500, "DB3: archived read -> 200 data");
    const archivedList = await listGroupBudgets(g2Id, member, M_SUMMARY);
    check(archivedList.length >= 2, "DB3: archived list still readable");
    g2.archived = false;
    await g2.save();

    /* --------------- DB-4. group progress uses actor (owner) share ------------- */
    await makeExpense({
      group: g1Id, createdBy: member, title: "Group uber trip", amountMinor: 2000,
      expenseDate: d("2025-10-10T12:00:00.000Z"),
      shares: [
        { userId: member, amountMinor: 1500 },
        { userId: owner, amountMinor: 500 },
      ],
    });
    await groupBudget(g1Id, owner, M_GROUP, "Travel", 500);

    const ownerSummary = await summarizeGroup(g1Id, owner, M_GROUP);
    eq(ownerSummary.budgets.length, 1, "DB4: one group budget");
    eq(ownerSummary.budgets[0]?.spentMinor, 500, "DB4: owner progress = owner's share (500), not full amount (2000)");
    eq(ownerSummary.budgets[0]?.status, "near_limit", "DB4: owner share exactly at limit -> near_limit (proves not full amount)");
    eq(ownerSummary.budgets[0]?.remainingMinor, 0, "DB4: remaining 0");
    eq(ownerSummary.overview.totalBudgetMinor, 500, "DB4: overview budgeted");
    eq(ownerSummary.overview.totalSpentMinor, 500, "DB4: overview spent = owner share");
    eq(ownerSummary.breakdown[0]?.spentMinor, 500, "DB4: breakdown also owner-share perspective");
    eq(ownerSummary.budgets[0]?.canManage, true, "DB4: creator canManage=true");

    const memberSummary = await summarizeGroup(g1Id, member, M_GROUP);
    eq(memberSummary.budgets[0]?.spentMinor, 500, "DB4: member view also uses budget owner's share (not the viewer's 1500)");
    eq(memberSummary.budgets[0]?.status, "near_limit", "DB4: member view perspective matches owner (500/500 near, not over)");
    eq(memberSummary.budgets[0]?.canManage, false, "DB4: member canManage=false");

    /* ------------------- DB-5. pause = alert mute, totals unchanged -------------- */
    await makeExpense({
      createdBy: owner, title: "Swiggy dinner", amountMinor: 900,
      expenseDate: d("2025-09-10T12:00:00.000Z"),
      shares: [{ userId: owner, amountMinor: 900 }],
    });
    const pausedBudgetId = await personalBudget(owner, M_PAUSE, "Food & Drinks", 1000);
    const pausedDoc = await setPersonalBudgetActive(owner, pausedBudgetId, false);
    eq(pausedDoc.active, false, "DB5: pause -> active=false");
    const pausedAgain = await setPersonalBudgetActive(owner, pausedBudgetId, false);
    eq(pausedAgain.active, false, "DB5: pause is idempotent");

    const pauseSummary = await summarizePersonal(owner, M_PAUSE);
    eq(pauseSummary.budgets[0]?.spentMinor, 900, "DB5: paused budget still counts toward progress/totals");
    eq(pauseSummary.budgets[0]?.active, false, "DB5: summary reports paused state");
    eq(pauseSummary.overview.totalSpentMinor, 900, "DB5: totals unchanged by pause state");

    const resumed = await setPersonalBudgetActive(owner, pausedBudgetId, true);
    eq(resumed.active, true, "DB5: resume -> active=true");
    const resumeSummary = await summarizePersonal(owner, M_PAUSE);
    eq(resumeSummary.budgets[0]?.active, true, "DB5: summary reports resumed state");

    /* ---------------------- DB-6. alert engine (current month) ------------------ */
    // S1: 89% -> no claim.
    await makeExpense({
      createdBy: owner, title: "Swiggy dinner", amountMinor: 890,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 890 }],
    });
    const s1 = await personalBudget(owner, M_NOW, "Food & Drinks", 1000);

    // S2: exactly 90% -> near_limit, dedup, no re-fire after drop/re-cross.
    const s2Expense = await makeExpense({
      createdBy: owner, title: "Uber ride", amountMinor: 900,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 900 }],
    });
    const s2 = await personalBudget(owner, M_NOW, "Travel", 1000);

    // S3: jumps straight to over_budget -> claims both, delivers one.
    await makeExpense({
      createdBy: owner, title: "Electricity bill", amountMinor: 1100,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 1100 }],
    });
    const s3 = await personalBudget(owner, M_NOW, "Bills", 1000);

    // S4: escalation near -> over -> cap at 2 notifications.
    const s4Expense = await makeExpense({
      createdBy: owner, title: "Amazon order", amountMinor: 900,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 900 }],
    });
    const s4 = await personalBudget(owner, M_NOW, "Shopping", 1000);

    // S5: starts paused at over-budget -> excluded until resumed.
    await makeExpense({
      createdBy: owner, title: "Movie night", amountMinor: 1100,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 1100 }],
    });
    const s5 = await personalBudget(owner, M_NOW, "Entertainment", 1000);
    await setPersonalBudgetActive(owner, s5, false);

    // S6: over-budget owner whose user record then disappears -> claim, no delivery.
    await makeExpense({
      createdBy: ghost, title: "Zebra item", amountMinor: 1100,
      expenseDate: new Date(), shares: [{ userId: ghost, amountMinor: 1100 }],
    });
    const s6 = await personalBudget(ghost, M_NOW, "Others", 1000);
    await User.deleteOne({ _id: new Types.ObjectId(ghost) });

    // S7: past-month budget is never scanned.
    const s7 = await personalBudget(owner, M_PAUSE, "Entertainment", 1000);

    // S8 (group): owner share 500 of 1100 -> below threshold while full amount would alert.
    const s8Expense = await makeExpense({
      group: g1Id, createdBy: owner, title: "Movie night", amountMinor: 1100,
      expenseDate: new Date(),
      shares: [
        { userId: owner, amountMinor: 500 },
        { userId: member, amountMinor: 600 },
      ],
    });
    const s8 = await groupBudget(g1Id, owner, M_NOW, "Entertainment", 1000);

    // S8b (archived group): over-budget but archived -> skip without claim.
    await makeExpense({
      group: g2Id, createdBy: owner, title: "Swiggy dinner", amountMinor: 1200,
      expenseDate: new Date(), shares: [{ userId: owner, amountMinor: 1200 }],
    });
    const s8b = await groupBudget(g2Id, owner, M_NOW, "Food & Drinks", 1000);
    g2.archived = true;
    await g2.save();

    /* run 1 */
    await processDueBudgetAlerts();
    eq(await ledgerCount(s1), 0, "DB6.run1: 89% -> no claim");
    eq(await alertCount(owner, s1), 0, "DB6.run1: 89% -> no notification");
    eq(await ledgerCount(s2), 1, "DB6.run1: 90% -> near_limit claimed once");
    eq(await alertCount(owner, s2), 1, "DB6.run1: 90% -> one notification");
    eq(await ledgerCount(s3), 2, "DB6.run1: straight over -> both levels claimed");
    eq(await alertCount(owner, s3), 1, "DB6.run1: straight over -> only highest delivered");
    eq(await ledgerCount(s4), 1, "DB6.run1: escalation first leg near claimed");
    eq(await alertCount(owner, s4), 1, "DB6.run1: escalation first leg delivered");
    eq(await ledgerCount(s5), 0, "DB6.run1: paused budget excluded (no claim)");
    eq(await alertCount(owner, s5), 0, "DB6.run1: paused budget no notification");
    eq(await ledgerCount(s6), 2, "DB6.run1: missing recipient still claims both levels");
    eq(await Notification.countDocuments({ recipient: new Types.ObjectId(ghost), type: "budget_alert" }), 0, "DB6.run1: missing recipient gets no notification");
    eq(await ledgerCount(s7), 0, "DB6.run1: past-month budget never scanned");
    eq(await ledgerCount(s8), 0, "DB6.run1: group owner share 500/1000 below threshold (not full-amount math)");
    eq(await ledgerCount(s8b), 0, "DB6.run1: archived group skipped without claim");

    const s2Alert = await Notification.findOne({
      recipient: new Types.ObjectId(owner), type: "budget_alert", "metadata.budgetId": s2,
    }).sort({ createdAt: -1 });
    eq(s2Alert?.group?.toString(), PERSONAL_NOTIFICATION_GROUP, "DB6: personal alert uses the sentinel group");
    eq(s2Alert?.actor?.toString(), owner, "DB6: alert actor = budget owner");
    eq(s2Alert?.metadata.level, "near_limit", "DB6: metadata level");
    eq(s2Alert?.metadata.spentMinor, 900, "DB6: metadata spentMinor");
    eq(s2Alert?.metadata.limitMinor, 1000, "DB6: metadata limitMinor");
    eq(s2Alert?.metadata.percentUsed, 90, "DB6: metadata percentUsed");
    eq(s2Alert?.metadata.link, `/tools/budget?scope=personal&month=${M_NOW}`, "DB6: metadata deep link");
    eq(s2Alert?.metadata.category, "Travel", "DB6: metadata category");

    const s3Alert = await Notification.findOne({
      recipient: new Types.ObjectId(owner), type: "budget_alert", "metadata.budgetId": s3,
    });
    eq(s3Alert?.metadata.level, "over_budget", "DB6: jump-to-over delivers over_budget");

    /* run 2: idempotent */
    await processDueBudgetAlerts();
    eq(await ledgerCount(s2), 1, "DB6.run2: repeated run does not re-claim");
    eq(await alertCount(owner, s2), 1, "DB6.run2: repeated run does not re-notify");
    eq(await alertCount(owner, s3), 1, "DB6.run2: over-budget stays at one notification");
    eq(await ledgerCount(s8b), 0, "DB6.run2: archived group still unclaimed");

    /* drop below then re-cross 90%: permanent claim, no re-fire */
    await Expense.updateOne({ _id: s2Expense }, { $set: { amountMinor: 800 } });
    await processDueBudgetAlerts();
    eq(await ledgerCount(s2), 1, "DB6.drop: drop to 80% claims nothing new");
    await Expense.updateOne({ _id: s2Expense }, { $set: { amountMinor: 900 } });
    await processDueBudgetAlerts();
    eq(await ledgerCount(s2), 1, "DB6.recross: re-crossing 90% does not re-claim");
    eq(await alertCount(owner, s2), 1, "DB6.recross: re-crossing 90% does not re-notify");

    /* escalation to over: second notification, then cap */
    await Expense.updateOne({ _id: s4Expense }, { $set: { amountMinor: 1100 } });
    await processDueBudgetAlerts();
    eq(await ledgerCount(s4), 2, "DB6.escalation: over level claimed");
    eq(await alertCount(owner, s4), 2, "DB6.escalation: exactly two notifications for the budget");
    await Expense.updateOne({ _id: s4Expense }, { $set: { amountMinor: 1200 } });
    await processDueBudgetAlerts();
    eq(await ledgerCount(s4), 2, "DB6.cap: still two claims (max two levels)");
    eq(await alertCount(owner, s4), 2, "DB6.cap: capped at two notifications per budget per month");

    /* resume re-arms a paused over-budget budget */
    await setPersonalBudgetActive(owner, s5, true);
    await processDueBudgetAlerts();
    eq(await ledgerCount(s5), 2, "DB6.resume: resumed over-budget claims both levels");
    eq(await alertCount(owner, s5), 1, "DB6.resume: resumed over-budget delivers once");

    /* group alert: raise owner share above the limit -> over, owner perspective */
    await Expense.updateOne(
      { _id: s8Expense },
      { $set: { participantShares: [
        { userId: new Types.ObjectId(owner), amountMinor: 1050 },
        { userId: new Types.ObjectId(member), amountMinor: 50 },
      ] } },
    );
    await processDueBudgetAlerts();
    eq(await ledgerCount(s8), 2, "DB6.group: owner share 1050 > 1000 -> both levels claimed");
    eq(await alertCount(owner, s8), 1, "DB6.group: one notification to the budget owner");
    const s8Alert = await Notification.findOne({
      recipient: new Types.ObjectId(owner), type: "budget_alert", "metadata.budgetId": s8,
    });
    eq(s8Alert?.group?.toString(), g1Id, "DB6.group: real group id on the notification");
    eq(s8Alert?.metadata.spentMinor, 1050, "DB6.group: spentMinor is the owner's share, not the full 1100");
    eq(s8Alert?.metadata.level, "over_budget", "DB6.group: level");
    eq(
      s8Alert?.metadata.link,
      `/tools/budget?scope=group&month=${M_NOW}&groupId=${g1Id}`,
      "DB6.group: deep link carries scope/month/groupId",
    );
    eq(await alertCount(member, s8), 0, "DB6.group: member is not notified (owner-only delivery)");

    /* unarchiving re-arms the archived group's budget */
    g2.archived = false;
    await g2.save();
    await processDueBudgetAlerts();
    eq(await ledgerCount(s8b), 2, "DB6.rearm: unarchived group budget claims after restore");
    eq(await alertCount(owner, s8b), 1, "DB6.rearm: unarchived group budget delivers once");

    const s8bAlert = await Notification.findOne({
      recipient: new Types.ObjectId(owner), type: "budget_alert", "metadata.budgetId": s8b,
    });
    eq(s8bAlert?.metadata.groupId, g2Id, "DB6.rearm: group metadata carries groupId");
    eq(s8bAlert?.metadata.groupName, "Budget selftest archived group", "DB6.rearm: group metadata carries groupName");

    /* ---------------------- DB-7. group lifecycle ---------------------- */
    await groupBudget(g1Id, owner, M_LIFECYCLE, "Bills", 1500);
    await BudgetAlertLedger.create({
      owner: ownerOid, scope: "group", group: g1._id, month: M_LIFECYCLE,
      category: "Bills", level: "near_limit", budget: trackedBudgetIds[trackedBudgetIds.length - 1],
    });

    const g1BudgetsBefore = await Budget.countDocuments({ group: g1._id });
    const g1LedgerBefore = await BudgetAlertLedger.countDocuments({ group: g1._id });
    const g1AlertsBefore = await Notification.countDocuments({ group: g1._id, type: "budget_alert" });
    check(g1BudgetsBefore > 0 && g1LedgerBefore > 0 && g1AlertsBefore > 0, "DB7: fixture data present before delete");

    await deleteGroupBudgetData(g1Id);
    eq(await Budget.countDocuments({ group: g1._id }), 0, "DB7: group budgets removed on permanent delete");
    eq(await BudgetAlertLedger.countDocuments({ group: g1._id }), 0, "DB7: alert ledger removed on permanent delete");
    eq(
      await Notification.countDocuments({ group: g1._id, type: "budget_alert" }),
      g1AlertsBefore,
      "DB7: delivered notifications preserved (history is never deleted)",
    );
    const personalSurvivor = await Budget.countDocuments({ owner: ownerOid, scope: "personal" });
    check(personalSurvivor > 0, "DB7: personal budgets survive a group purge");

    // Pause-on-leave (separate group so it is not affected by the purge above).
    // Create gate = group creator OR active role-owner. `member` is the creator,
    // `owner` is the role-owner, so both may create budgets under test.
    const g3 = (await Group.create({
      name: "Budget selftest leave group",
      currency: "INR",
      createdBy: memberOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: memberOid, role: "member", status: "active", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g3Id = g3._id.toString();
    await groupBudget(g3Id, member, M_LIFECYCLE, "Travel", 2000);
    await groupBudget(g3Id, member, M_LIFECYCLE, "Bills", 2200);
    await groupBudget(g3Id, owner, M_LIFECYCLE, "Food & Drinks", 3000);

    await pauseBudgetsForLeavingMember(g3Id, member);
    eq(await Budget.countDocuments({ group: g3._id, owner: memberOid, active: false }), 2, "DB7: leaving pauses budgets the leaver created");
    eq(await Budget.countDocuments({ group: g3._id, owner: ownerOid, active: true }), 1, "DB7: other members' budgets untouched");

    /* delete a personal budget (basic flow) */
    const doomedId = await personalBudget(owner, M_PAUSE, "Others", 400);
    await deletePersonalBudget(owner, doomedId);
    await expectError(() => getPersonalBudget(owner, doomedId), 404, "DB7: deleted personal budget -> 404");
  } finally {
    await cleanUp();
    await mongoose.disconnect().catch(() => undefined);
  }
}

async function personalBudgetId(ownerId: string, month: string, category: (typeof SPENDING_CATEGORIES)[number]): Promise<string> {
  const doc = (await Budget.findOne({
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
    month,
    category,
  })) as unknown as { _id: Types.ObjectId } | null;
  if (!doc) throw new Error(`budget not found for ${month}/${category}`);
  return doc._id.toString();
}

/* --------------------------------- runner --------------------------------- */

(async () => {
  try {
    await runPart2();
  } catch (err) {
    failures++;
    failuresList.push(`FAIL: unhandled error in database phase: ${err instanceof Error ? err.message : String(err)}`);
    await mongoose.disconnect().catch(() => undefined);
  }

  console.log("PASS=" + passCount.n + " FAIL=" + failures);
  if (failures > 0) {
    failuresList.forEach((f) => console.log(f));
    process.exit(1);
  }
})();
