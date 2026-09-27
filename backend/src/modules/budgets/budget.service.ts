import { Types } from "mongoose";
import { ApiError } from "../../utils/ApiError.js";
import { Group, type GroupDocument } from "../groups/group.model.js";
import { User } from "../auth/auth.model.js";
import { notify } from "../notifications/notification.service.js";
import { PERSONAL_NOTIFICATION_GROUP } from "../reminders/reminder.types.js";
import {
  aggregateByMonthCategory,
  aggregateGroupShareByMonthCategory,
} from "../analytics/analytics.service.js";
import type { SpendingCategory } from "../analytics/analytics.types.js";
import { Budget, BudgetAlertLedger, type BudgetDocument } from "./budget.model.js";
import {
  alertLevel,
  budgetLink,
  budgetStatus,
  buildBudgetAlertContent,
  levelsUpTo,
  monthRange,
  percentAllocatedOf,
  percentUsedOf,
  usagePercentOf,
  utcMonthOf,
} from "./budget.logic.js";
import type { CreateBudgetInput, UpdateBudgetInput } from "./budget.validation.js";
import type {
  AlertLevel,
  BudgetAlertSummary,
  BudgetProgress,
  BudgetPublic,
  BudgetSummary,
} from "./budget.types.js";

/* --------------------------------- helpers -------------------------------- */

const isDuplicateKeyError = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;

const findGroupOrThrow = async (groupId: string): Promise<GroupDocument> => {
  const group = await Group.findById(groupId);
  if (!group) {
    throw new ApiError(404, "Group not found");
  }
  return group as unknown as GroupDocument;
};

const getMembership = (group: GroupDocument, userId: string) =>
  group.members.find((m) => m.userId.toString() === userId);

/** Active member only; uniform 404 so non-members cannot probe group existence. */
const assertActorActive = (group: GroupDocument, actorId: string): void => {
  const member = getMembership(group, actorId);
  if (!member || member.status !== "active") {
    throw new ApiError(404, "Group not found");
  }
};

const ensureWritable = (group: GroupDocument): void => {
  if (group.archived) {
    throw new ApiError(409, "Archived groups are read-only");
  }
};

const getOwnerId = (group: GroupDocument): string | null => {
  const owner = group.members.find((m) => m.role === "owner" && m.status === "active");
  return owner ? owner.userId.toString() : null;
};

/**
 * Group budget management (create included): the budget creator, the group's
 * creator, or the current active group owner. Active members without that
 * role are read-only (approved Phase 5 decision).
 */
const canManageBudget = (
  budget: BudgetDocument,
  actorId: string,
  group: GroupDocument | null,
): boolean => {
  if (budget.owner.toString() === actorId) return true;
  if (!group) return false;
  return group.createdBy.toString() === actorId || getOwnerId(group) === actorId;
};

const assertCanManageBudget = (
  group: GroupDocument,
  budget: BudgetDocument,
  actorId: string,
): void => {
  assertActorActive(group, actorId);
  if (!canManageBudget(budget, actorId, group)) {
    throw new ApiError(403, "Only the budget creator, the group creator, or the group owner can manage this budget");
  }
};

const toPublicBudget = (budget: BudgetDocument, canManage: boolean): BudgetPublic => ({
  id: budget._id.toString(),
  owner: budget.owner.toString(),
  scope: budget.scope,
  group: budget.group ? budget.group.toString() : null,
  month: budget.month,
  category: budget.category,
  amountMinor: budget.amountMinor,
  active: budget.active,
  canManage,
  createdAt: budget.createdAt.toISOString(),
  updatedAt: budget.updatedAt.toISOString(),
});

const toProgress = (budget: BudgetDocument, spentMinor: number, canManage: boolean): BudgetProgress => ({
  ...toPublicBudget(budget, canManage),
  spentMinor,
  remainingMinor: budget.amountMinor - spentMinor,
  percentUsed: percentUsedOf(spentMinor, budget.amountMinor),
  status: budgetStatus(spentMinor, budget.amountMinor),
});

const findPersonalBudgetOrThrow = async (ownerId: string, budgetId: string): Promise<BudgetDocument> => {
  const budget = (await Budget.findOne({
    _id: budgetId,
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
  })) as BudgetDocument | null;
  if (!budget) {
    throw new ApiError(404, "Budget not found");
  }
  return budget;
};

const findGroupBudgetOrThrow = async (groupId: string, budgetId: string): Promise<BudgetDocument> => {
  const budget = (await Budget.findOne({
    _id: budgetId,
    group: new Types.ObjectId(groupId),
    scope: "group",
  })) as BudgetDocument | null;
  if (!budget) {
    throw new ApiError(404, "Budget not found");
  }
  return budget;
};

const duplicateBudgetError = (): ApiError =>
  new ApiError(409, "A budget for this category already exists for that month");

/* ------------------------------ spend derivation -------------------------- */

type SpendMap = Map<SpendingCategory, number>;

const spendCacheKey = (scope: string, owner: string, groupId: string, month: string): string =>
  `${scope}|${owner}|${groupId}|${month}`;

/**
 * Classified spend for one month from one perspective:
 * - personal: full amounts of the owner's own (non-group, non-voided) expenses;
 * - group:    the owner's participantShares slice of the group's expenses
 *             (parity with the analytics group-share aggregation).
 * Everything is derived at request time; nothing is stored.
 */
async function spendByCategory(
  scope: "personal" | "group",
  owner: string,
  groupId: string | null,
  month: string,
): Promise<SpendMap> {
  const { start, end } = monthRange(month);
  const filter: Record<string, unknown> = {
    voided: { $ne: true },
    expenseDate: { $gte: start, $lt: end },
    ...(scope === "personal"
      ? { group: null, createdBy: new Types.ObjectId(owner) }
      : { group: new Types.ObjectId(groupId as string) }),
  };

  const rows =
    scope === "personal"
      ? await aggregateByMonthCategory(filter)
      : await aggregateGroupShareByMonthCategory(owner, filter);

  const map: SpendMap = new Map();
  for (const row of rows) {
    if (row._id.month !== month) continue;
    map.set(row._id.category, (map.get(row._id.category) ?? 0) + row.amountMinor);
  }
  return map;
}

function mergeSpendMaps(maps: SpendMap[]): SpendMap {
  const merged: SpendMap = new Map();
  for (const map of maps) {
    for (const [category, amount] of map) {
      merged.set(category, (merged.get(category) ?? 0) + amount);
    }
  }
  return merged;
}

/* --------------------------------- summaries ------------------------------ */

interface BudgetEntry {
  budget: BudgetDocument;
  canManage: boolean;
  spentMinor: number;
}

/**
 * Assemble the single-fetch summary. Progress is backend-authoritative:
 * status/percent are computed here so the UI never re-implements thresholds.
 * Overview totals count budgeted categories only; the breakdown additionally
 * lists unbudgeted spend (all classified categories with spend > 0).
 */
function assembleSummary(
  scope: "personal" | "group",
  month: string,
  group: string | null,
  entries: BudgetEntry[],
  breakdownMap: SpendMap,
): BudgetSummary {
  const budgets = entries.map((entry) => toProgress(entry.budget, entry.spentMinor, entry.canManage));

  const totalBudgetMinor = budgets.reduce((sum, b) => sum + b.amountMinor, 0);
  const totalSpentMinor = budgets.reduce((sum, b) => sum + b.spentMinor, 0);

  const breakdown = [...breakdownMap.entries()]
    .filter(([, spentMinor]) => spentMinor > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([category, spentMinor]) => ({ category, spentMinor }));

  const allocation = budgets
    .map((b) => ({
      category: b.category,
      amountMinor: b.amountMinor,
      percentAllocated: percentAllocatedOf(b.amountMinor, totalBudgetMinor),
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  return {
    month,
    scope,
    group,
    overview: {
      totalBudgetMinor,
      totalSpentMinor,
      remainingMinor: totalBudgetMinor - totalSpentMinor,
      usagePercent: usagePercentOf(totalSpentMinor, totalBudgetMinor),
      budgetCount: budgets.length,
    },
    budgets,
    breakdown,
    allocation,
  };
}

/* ---------------------------------- create -------------------------------- */

export async function createPersonalBudget(
  actorId: string,
  input: CreateBudgetInput,
): Promise<BudgetPublic> {
  try {
    const budget = (await Budget.create({
      owner: new Types.ObjectId(actorId),
      scope: "personal",
      group: null,
      month: input.month,
      category: input.category,
      amountMinor: input.amountMinor,
      active: true,
    })) as BudgetDocument;
    return toPublicBudget(budget, true);
  } catch (err) {
    if (isDuplicateKeyError(err)) throw duplicateBudgetError();
    throw err;
  }
}

export async function createGroupBudget(
  groupId: string,
  actorId: string,
  input: CreateBudgetInput,
): Promise<BudgetPublic> {
  const group = await findGroupOrThrow(groupId);
  ensureWritable(group);
  assertActorActive(group, actorId);
  const isGroupManager = group.createdBy.toString() === actorId || getOwnerId(group) === actorId;
  if (!isGroupManager) {
    throw new ApiError(403, "Only the group creator or the group owner can create budgets");
  }

  try {
    const budget = (await Budget.create({
      owner: new Types.ObjectId(actorId),
      scope: "group",
      group: group._id,
      month: input.month,
      category: input.category,
      amountMinor: input.amountMinor,
      active: true,
    })) as BudgetDocument;
    return toPublicBudget(budget, true);
  } catch (err) {
    if (isDuplicateKeyError(err)) throw duplicateBudgetError();
    throw err;
  }
}

/* ------------------------------------ list -------------------------------- */

export async function listPersonalBudgets(
  ownerId: string,
  month: string,
): Promise<BudgetProgress[]> {
  const budgets = (await Budget.find({
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
    month,
  }).sort({ category: 1, _id: 1 })) as BudgetDocument[];
  if (budgets.length === 0) return [];

  const spend = await spendByCategory("personal", ownerId, null, month);
  return budgets.map((budget) => toProgress(budget, spend.get(budget.category) ?? 0, true));
}

export async function listGroupBudgets(
  groupId: string,
  viewerId: string,
  month: string,
): Promise<BudgetProgress[]> {
  const group = await findGroupOrThrow(groupId);
  assertActorActive(group, viewerId);

  const budgets = (await Budget.find({
    group: group._id,
    scope: "group",
    month,
  }).sort({ category: 1, _id: 1 })) as BudgetDocument[];
  if (budgets.length === 0) return [];

  const ownerIds = [...new Set(budgets.map((b) => b.owner.toString()))];
  const maps = new Map<string, SpendMap>();
  for (const ownerId of ownerIds) {
    maps.set(ownerId, await spendByCategory("group", ownerId, groupId, month));
  }

  return budgets.map((budget) => {
    const spend = maps.get(budget.owner.toString()) ?? new Map();
    return toProgress(budget, spend.get(budget.category) ?? 0, canManageBudget(budget, viewerId, group));
  });
}

/* --------------------------------- summary -------------------------------- */

export async function summarizePersonal(ownerId: string, month: string): Promise<BudgetSummary> {
  const budgets = (await Budget.find({
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
    month,
  }).sort({ category: 1, _id: 1 })) as BudgetDocument[];
  if (budgets.length === 0) {
    return assembleSummary("personal", month, null, [], new Map());
  }

  const spend = await spendByCategory("personal", ownerId, null, month);
  const entries = budgets.map((budget) => ({
    budget,
    canManage: true,
    spentMinor: spend.get(budget.category) ?? 0,
  }));
  return assembleSummary("personal", month, null, entries, spend);
}

export async function summarizeGroup(
  groupId: string,
  viewerId: string,
  month: string,
): Promise<BudgetSummary> {
  const group = await findGroupOrThrow(groupId);
  assertActorActive(group, viewerId);

  const budgets = (await Budget.find({
    group: group._id,
    scope: "group",
    month,
  }).sort({ category: 1, _id: 1 })) as BudgetDocument[];
  if (budgets.length === 0) {
    return assembleSummary("group", month, groupId, [], new Map());
  }

  // Progress uses each budget's own owner's share; the breakdown merges those
  // perspectives (identical to a single owner in the common case).
  const ownerIds = [...new Set(budgets.map((b) => b.owner.toString()))];
  const maps = new Map<string, SpendMap>();
  for (const ownerId of ownerIds) {
    maps.set(ownerId, await spendByCategory("group", ownerId, groupId, month));
  }

  const entries = budgets.map((budget) => {
    const spend = maps.get(budget.owner.toString()) ?? new Map();
    return {
      budget,
      canManage: canManageBudget(budget, viewerId, group),
      spentMinor: spend.get(budget.category) ?? 0,
    };
  });
  const breakdownMap = mergeSpendMaps([...maps.values()]);
  return assembleSummary("group", month, groupId, entries, breakdownMap);
}

/* ------------------------------------ get --------------------------------- */

export async function getPersonalBudget(ownerId: string, budgetId: string): Promise<BudgetProgress> {
  const budget = await findPersonalBudgetOrThrow(ownerId, budgetId);
  const spend = await spendByCategory("personal", ownerId, null, budget.month);
  return toProgress(budget, spend.get(budget.category) ?? 0, true);
}

export async function getGroupBudget(
  groupId: string,
  budgetId: string,
  viewerId: string,
): Promise<BudgetProgress> {
  const group = await findGroupOrThrow(groupId);
  const budget = await findGroupBudgetOrThrow(groupId, budgetId);
  assertActorActive(group, viewerId);
  const spend = await spendByCategory("group", budget.owner.toString(), groupId, budget.month);
  return toProgress(budget, spend.get(budget.category) ?? 0, canManageBudget(budget, viewerId, group));
}

/* ---------------------------------- update -------------------------------- */

export async function updatePersonalBudget(
  ownerId: string,
  budgetId: string,
  input: UpdateBudgetInput,
): Promise<BudgetPublic> {
  const budget = await findPersonalBudgetOrThrow(ownerId, budgetId);
  applyBudgetEdits(budget, input);
  try {
    await budget.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw duplicateBudgetError();
    throw err;
  }
  return toPublicBudget(budget, true);
}

export async function updateGroupBudget(
  groupId: string,
  budgetId: string,
  actorId: string,
  input: UpdateBudgetInput,
): Promise<BudgetPublic> {
  const group = await findGroupOrThrow(groupId);
  const budget = await findGroupBudgetOrThrow(groupId, budgetId);
  ensureWritable(group);
  assertCanManageBudget(group, budget, actorId);
  applyBudgetEdits(budget, input);
  try {
    await budget.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw duplicateBudgetError();
    throw err;
  }
  return toPublicBudget(budget, true);
}

function applyBudgetEdits(budget: BudgetDocument, input: UpdateBudgetInput): void {
  if (input.month !== undefined) budget.month = input.month;
  if (input.category !== undefined) budget.category = input.category;
  if (input.amountMinor !== undefined) budget.amountMinor = input.amountMinor;
}

/* ---------------------------------- delete -------------------------------- */

export async function deletePersonalBudget(ownerId: string, budgetId: string): Promise<void> {
  const budget = await findPersonalBudgetOrThrow(ownerId, budgetId);
  // Alert-ledger claims for the month are intentionally kept: recreating the
  // same {scope, month, category} budget must not re-arm spent alert slots.
  await Budget.deleteOne({ _id: budget._id });
}

export async function deleteGroupBudget(
  groupId: string,
  budgetId: string,
  actorId: string,
): Promise<void> {
  const group = await findGroupOrThrow(groupId);
  const budget = await findGroupBudgetOrThrow(groupId, budgetId);
  ensureWritable(group);
  assertCanManageBudget(group, budget, actorId);
  await Budget.deleteOne({ _id: budget._id });
}

/* ------------------------------- pause/resume ----------------------------- */

export async function setPersonalBudgetActive(
  ownerId: string,
  budgetId: string,
  active: boolean,
): Promise<BudgetPublic> {
  const budget = await findPersonalBudgetOrThrow(ownerId, budgetId);
  if (budget.active !== active) {
    budget.active = active;
    await budget.save();
  }
  return toPublicBudget(budget, true);
}

export async function setGroupBudgetActive(
  groupId: string,
  budgetId: string,
  actorId: string,
  active: boolean,
): Promise<BudgetPublic> {
  const group = await findGroupOrThrow(groupId);
  const budget = await findGroupBudgetOrThrow(groupId, budgetId);
  ensureWritable(group);
  assertCanManageBudget(group, budget, actorId);
  if (budget.active !== active) {
    budget.active = active;
    await budget.save();
  }
  return toPublicBudget(budget, true);
}

/* ------------------------------- group lifecycle -------------------------- */

/**
 * Pause every budget created by `userId` inside `groupId` when the member
 * leaves or is removed, mirroring the reminder/recurring lifecycle: their
 * budgets stop alerting without definitions or history being deleted.
 * Paused budgets keep contributing to progress/overview totals.
 */
export async function pauseBudgetsForLeavingMember(groupId: string, userId: string): Promise<void> {
  await Budget.updateMany(
    { group: new Types.ObjectId(groupId), owner: new Types.ObjectId(userId), active: true },
    { $set: { active: false } },
  );
}

/** Remove all budgets + alert-ledger claims for a group being purged.
 * Delivered notifications are historical records and are never deleted. */
export async function deleteGroupBudgetData(groupId: string): Promise<void> {
  const groupObjectId = new Types.ObjectId(groupId);
  await BudgetAlertLedger.deleteMany({ group: groupObjectId });
  await Budget.deleteMany({ group: groupObjectId });
}

/* ------------------------------- alert engine ----------------------------- */

/**
 * One-shot scheduler entry point for budget alerts (stage 3 in run-scheduler,
 * after recurring generation so same-day expenses count). Evaluates every
 * active budget for the current UTC month:
 *
 * - archived groups skip WITHOUT claiming (re-arm on restore); paused budgets
 *   are excluded by the query (pause = alert mute);
 * - levels at or below the current level are claimed in the ledger FIRST so
 *   racing runs can never double-notify; only the highest newly-claimed level
 *   is delivered (max two notifications per budget per month);
 * - the group perspective and recipient are always the budget's owner (the
 *   scheduler runs without an authenticated viewer);
 * - no historical months are back-filled.
 */
export async function processDueBudgetAlerts(now = new Date()): Promise<BudgetAlertSummary> {
  const summary: BudgetAlertSummary = { scanned: 0, claimed: 0, notified: 0, skipped: 0, failed: 0 };
  const month = utcMonthOf(now);

  const budgets = (await Budget.find({ month, active: true })) as BudgetDocument[];
  const spendMemo = new Map<string, SpendMap>();
  const groupMemo = new Map<string, GroupDocument | null>();

  for (const budget of budgets) {
    summary.scanned++;
    try {
      let groupName: string | undefined;
      if (budget.scope === "group") {
        const gid = budget.group ? budget.group.toString() : "";
        if (!groupMemo.has(gid)) {
          groupMemo.set(gid, (await Group.findById(gid)) as GroupDocument | null);
        }
        const group = groupMemo.get(gid) ?? null;
        if (!group || group.archived) {
          summary.skipped++;
          continue;
        }
        groupName = group.name;
      }

      const ownerStr = budget.owner.toString();
      const groupIdStr = budget.group ? budget.group.toString() : null;
      const memoKey = spendCacheKey(budget.scope, ownerStr, groupIdStr ?? "", month);
      let spend = spendMemo.get(memoKey);
      if (!spend) {
        spend = await spendByCategory(budget.scope, ownerStr, groupIdStr, month);
        spendMemo.set(memoKey, spend);
      }

      const spentMinor = spend.get(budget.category) ?? 0;
      const level = alertLevel(spentMinor, budget.amountMinor);
      if (level === null) {
        summary.skipped++;
        continue;
      }

      const levels = levelsUpTo(level);
      const claimed: AlertLevel[] = [];
      for (const candidate of levels) {
        try {
          await BudgetAlertLedger.create({
            owner: budget.owner,
            scope: budget.scope,
            group: budget.group,
            month,
            category: budget.category,
            level: candidate,
            budget: budget._id,
          });
          claimed.push(candidate);
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
        }
      }
      if (claimed.length === 0) {
        summary.skipped++;
        continue;
      }
      summary.claimed += claimed.length;

      const deliverLevel = claimed[claimed.length - 1];
      const recipientExists = await User.exists({ _id: budget.owner });
      if (!recipientExists) {
        summary.skipped++;
        continue;
      }

      const percentUsed = percentUsedOf(spentMinor, budget.amountMinor);
      const content = buildBudgetAlertContent({
        category: budget.category,
        level: deliverLevel,
        spentMinor,
        limitMinor: budget.amountMinor,
        month,
      });

      await notify([
        {
          recipientId: ownerStr,
          type: "budget_alert",
          groupId: budget.group ? budget.group.toString() : PERSONAL_NOTIFICATION_GROUP,
          actorId: ownerStr,
          metadata: {
            budgetId: budget._id.toString(),
            scope: budget.scope,
            month,
            category: budget.category,
            spentMinor,
            limitMinor: budget.amountMinor,
            percentUsed,
            level: deliverLevel,
            title: content.title,
            message: content.message,
            ...(budget.scope === "group" && groupIdStr
              ? { groupId: groupIdStr, ...(groupName ? { groupName } : {}) }
              : {}),
            link: budgetLink(budget.scope, month, groupIdStr),
          },
        },
      ]);
      summary.notified++;
    } catch (err) {
      summary.failed++;
      console.error(
        `[budget-alerts] failed to process budget ${budget._id.toString()}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return summary;
}
