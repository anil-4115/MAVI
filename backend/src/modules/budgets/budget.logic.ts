/**
 * Pure budget logic — thresholds, month bounds, actor share, alert levels.
 * This module holds the ONLY copy of the budget thresholds (backend-authoritative):
 * the service computes status here and the UI renders whatever the API returns.
 * No DB access, no side effects — everything is selftest-friendly.
 */
import { addMonthsClamped, dayKeyToUtcDate } from "../recurring/recurrence.js";
import { formatMinorUnits } from "../common/money.js";
import type { ExpenseParticipantShare } from "../expenses/expense.types.js";
import type { SpendingCategory } from "../analytics/analytics.types.js";
import type { AlertLevel, BudgetStatus } from "./budget.types.js";

export const BUDGET_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Spend at or above this share of the limit is "approaching". */
export const APPROACH_PERCENT = 75;
/** Spend at or above this share of the limit alerts as near_limit. */
export const NEAR_LIMIT_PERCENT = 90;

export const isValidMonth = (value: unknown): value is string =>
  typeof value === "string" && BUDGET_MONTH_PATTERN.test(value);

/** UTC "YYYY-MM" key for an instant (same math as the analytics month key). */
export function utcMonthOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/**
 * Half-open UTC bounds [start, nextStart) for a "YYYY-MM" month key, built on
 * the shared recurrence day-key helpers so clamping rules stay in one place.
 */
export function monthRange(month: string): { start: Date; end: Date } {
  const start = dayKeyToUtcDate(`${month}-01`);
  const end = dayKeyToUtcDate(addMonthsClamped(`${month}-01`, 1));
  return { start, end };
}

/** Round to one decimal place (display only; never used for comparisons). */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Derive the progress status with integer-only comparisons:
 *   over_budget  spent > limit (strictly)
 *   near_limit   spent * 100 >= limit * 90
 *   approaching  spent * 100 >= limit * 75
 *   healthy      otherwise
 */
export function budgetStatus(spentMinor: number, limitMinor: number): BudgetStatus {
  if (spentMinor > limitMinor) return "over_budget";
  if (spentMinor * 100 >= limitMinor * NEAR_LIMIT_PERCENT) return "near_limit";
  if (spentMinor * 100 >= limitMinor * APPROACH_PERCENT) return "approaching";
  return "healthy";
}

/** Percent of the limit spent, rounded to one decimal (limit >= 1 always). */
export function percentUsedOf(spentMinor: number, limitMinor: number): number {
  return round1((spentMinor / limitMinor) * 100);
}

/** Alert level for current spend, or null when no alert applies. */
export function alertLevel(spentMinor: number, limitMinor: number): AlertLevel | null {
  if (spentMinor <= 0) return null;
  if (spentMinor > limitMinor) return "over_budget";
  if (spentMinor * 100 >= limitMinor * NEAR_LIMIT_PERCENT) return "near_limit";
  return null;
}

/**
 * Every level at or below `level` (ordered low -> high): an over-budget alert
 * also claims near_limit in the same run so a later partial regression can
 * never emit a stale near-limit notification.
 */
export function levelsUpTo(level: AlertLevel): AlertLevel[] {
  const index = (["near_limit", "over_budget"] as const).indexOf(level);
  return (["near_limit", "over_budget"] as const).slice(0, index + 1);
}

/** Overview usage percent, or null when nothing is budgeted. */
export function usagePercentOf(totalSpentMinor: number, totalBudgetMinor: number): number | null {
  if (totalBudgetMinor <= 0) return null;
  return round1((totalSpentMinor / totalBudgetMinor) * 100);
}

/** Share of one category's budget allocation. */
export function percentAllocatedOf(amountMinor: number, totalBudgetMinor: number): number {
  if (totalBudgetMinor <= 0) return 0;
  return round1((amountMinor / totalBudgetMinor) * 100);
}

/**
 * The actor's share of an expense (0-slice as stored), or null when the
 * expense has no participant entry for the user. Parity with the analytics
 * group-share math: budgets and analytics must agree on what "my share" is.
 */
export function shareForUser(
  expense: { readonly participantShares?: readonly ExpenseParticipantShare[] | null },
  userId: string,
): number | null {
  const entry = expense.participantShares?.find((share) => share.userId.toString() === userId);
  return entry ? entry.amountMinor : null;
}

/** Deep link for a budget notification (routes to the Budget Planner). */
export function budgetLink(scope: "personal" | "group", month: string, groupId?: string | null): string {
  const params = `scope=${scope}&month=${month}` + (groupId ? `&groupId=${groupId}` : "");
  return `/tools/budget?${params}`;
}

/** Human-readable title/message for a budget alert notification. */
export function buildBudgetAlertContent(input: {
  category: SpendingCategory;
  level: AlertLevel;
  spentMinor: number;
  limitMinor: number;
  month: string;
}): { title: string; message: string } {
  const spent = formatMinorUnits(input.spentMinor);
  const limit = formatMinorUnits(input.limitMinor);
  return input.level === "over_budget"
    ? {
        title: `Budget exceeded: ${input.category}`,
        message: `${input.category} is over budget for ${input.month}: spent ${spent} against a ${limit} limit.`,
      }
    : {
        title: `Budget near limit: ${input.category}`,
        message: `${input.category} is near its ${input.month} limit: spent ${spent} of ${limit}.`,
      };
}
