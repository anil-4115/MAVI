import type { Types } from "mongoose";
import type { SpendingCategory } from "../analytics/analytics.types.js";

/** `personal` = owned by one user; `group` = shared inside a group. */
export const BUDGET_SCOPES = ["personal", "group"] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

export const isBudgetScope = (value: unknown): value is BudgetScope =>
  typeof value === "string" && (BUDGET_SCOPES as readonly string[]).includes(value);

/**
 * Derived progress status. Computed ONLY by the backend (budget.logic) so the
 * thresholds live in one place; the UI renders whatever the API returns.
 *
 * - `healthy`     spent < 75% of the limit
 * - `approaching` spent >= 75% and < 90%
 * - `near_limit`  spent >= 90% and <= 100%
 * - `over_budget` spent strictly greater than the limit
 */
export type BudgetStatus = "healthy" | "approaching" | "near_limit" | "over_budget";

/** Alert escalation levels delivered as `budget_alert` notifications. */
export type AlertLevel = "near_limit" | "over_budget";

/** Ordered lowest -> highest (an over-budget claim also claims near_limit first). */
export const ALERT_LEVELS: readonly AlertLevel[] = ["near_limit", "over_budget"];

export const isAlertLevel = (value: unknown): value is AlertLevel =>
  typeof value === "string" && (ALERT_LEVELS as readonly string[]).includes(value);

/** Persisted budget definition. No aggregates are ever stored. */
export interface IBudget {
  owner: Types.ObjectId;
  scope: BudgetScope;
  group: Types.ObjectId | null;
  /** UTC "YYYY-MM" month the budget applies to. */
  month: string;
  category: SpendingCategory;
  amountMinor: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Idempotency ledger for delivered budget alerts. Natural-key claims
 * ({owner, scope, group, month, category, level}) survive a budget being
 * deleted and recreated, so a month can alert at most once per level per
 * budget no matter how many scheduler runs race.
 */
export interface IBudgetAlertLedger {
  owner: Types.ObjectId;
  scope: BudgetScope;
  group: Types.ObjectId | null;
  month: string;
  category: SpendingCategory;
  level: AlertLevel;
  budget: Types.ObjectId;
  createdAt: Date;
}

/** Safe, serialized budget. Never includes sensitive user fields. */
export interface BudgetPublic {
  id: string;
  owner: string;
  scope: BudgetScope;
  group: string | null;
  month: string;
  category: SpendingCategory;
  amountMinor: number;
  active: boolean;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A budget plus its derived progress for one month (backend-computed). */
export interface BudgetProgress extends BudgetPublic {
  spentMinor: number;
  remainingMinor: number;
  percentUsed: number;
  status: BudgetStatus;
}

export interface BudgetOverview {
  totalBudgetMinor: number;
  totalSpentMinor: number;
  remainingMinor: number;
  /** `null` only when nothing is budgeted (never fabricated). */
  usagePercent: number | null;
  budgetCount: number;
}

/** Classified spending for a month (budgeted AND unbudgeted categories). */
export interface BudgetCategorySpend {
  category: SpendingCategory;
  spentMinor: number;
}

export interface BudgetAllocation {
  category: SpendingCategory;
  amountMinor: number;
  percentAllocated: number;
}

/** Single-fetch payload powering the Budget Planner screen. */
export interface BudgetSummary {
  month: string;
  scope: BudgetScope;
  group: string | null;
  overview: BudgetOverview;
  budgets: BudgetProgress[];
  breakdown: BudgetCategorySpend[];
  allocation: BudgetAllocation[];
}

/** Result of one alert-engine run (scheduler logging + tests). */
export interface BudgetAlertSummary {
  scanned: number;
  claimed: number;
  notified: number;
  skipped: number;
  failed: number;
}
