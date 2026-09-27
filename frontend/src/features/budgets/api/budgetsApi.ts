import type { ApiEnvelope } from "../../../lib/types";
import api from "../../../services/api";

/**
 * Budget API contract (backend/src/modules/budgets/*).
 *
 * A budget is one (owner, scope, month, category) row: it stores only the limit
 * and its active flag. Every number on the planner screen (spend, remaining,
 * percent used, status) is derived per request by the backend, which is the
 * single source of truth for the 75%/90%/100% thresholds. The frontend only
 * formats what the API returns — it never re-implements the maths.
 *
 * The month is a UTC "YYYY-MM" key. Group budgets are managed by the budget
 * creator, the group creator or the group owner; plain members can read but not
 * change them (`canManage` is authoritative for the UI).
 */

export const BUDGET_SCOPES = ["personal", "group"] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

/** Backend-computed thresholds — rendered, never recalculated. */
export const BUDGET_STATUSES = ["healthy", "approaching", "near_limit", "over_budget"] as const;
export type BudgetStatus = (typeof BUDGET_STATUSES)[number];

export const BUDGET_STATUS_LABELS: Record<BudgetStatus, string> = {
  healthy: "On track",
  approaching: "Approaching limit",
  near_limit: "Near limit",
  over_budget: "Over budget",
};

/** Badge modifier suffix for each status (budgets.css defines the tones). */
export const BUDGET_STATUS_TONES: Record<BudgetStatus, string> = {
  healthy: "success",
  approaching: "warning",
  near_limit: "warning",
  over_budget: "danger",
};

/** Mirrors backend SpendingCategory (the classifier's categories). */
export const BUDGET_CATEGORIES = [
  "Food & Drinks",
  "Travel",
  "Shopping",
  "Bills",
  "Entertainment",
  "Others",
] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

/** Mirrors backend PublicBudget. */
export interface PublicBudget {
  id: string;
  owner: string;
  scope: BudgetScope;
  group: string | null;
  month: string;
  category: BudgetCategory;
  amountMinor: number;
  active: boolean;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Mirrors backend BudgetProgress. */
export interface BudgetProgress extends PublicBudget {
  spentMinor: number;
  remainingMinor: number;
  percentUsed: number;
  status: BudgetStatus;
}

/** Mirrors backend BudgetOverview. */
export interface BudgetOverview {
  totalBudgetMinor: number;
  totalSpentMinor: number;
  remainingMinor: number;
  /** `null` when nothing is budgeted — never substituted with a fabricated 0. */
  usagePercent: number | null;
  budgetCount: number;
}

/** Mirrors backend BudgetCategorySpend. */
export interface BudgetCategorySpend {
  category: BudgetCategory;
  spentMinor: number;
}

/** Mirrors backend BudgetAllocation. */
export interface BudgetAllocation {
  category: BudgetCategory;
  amountMinor: number;
  percentAllocated: number;
}

/** Mirrors backend BudgetSummary — one request powers the whole screen. */
export interface BudgetSummary {
  month: string;
  scope: BudgetScope;
  group: string | null;
  overview: BudgetOverview;
  budgets: BudgetProgress[];
  breakdown: BudgetCategorySpend[];
  allocation: BudgetAllocation[];
}

export interface CreateBudgetPayload {
  month?: string;
  category: BudgetCategory;
  amountMinor: number;
}

export interface UpdateBudgetPayload {
  month?: string;
  category?: BudgetCategory;
  amountMinor?: number;
}

type BudgetResponse = ApiEnvelope<{ budget: PublicBudget }>;
type BudgetListResponse = ApiEnvelope<{ month: string; budgets: PublicBudget[] }>;
type SummaryResponse = ApiEnvelope<BudgetSummary>;

/** The planner reads the summary (which embeds progress) instead of the list. */
export const fetchPersonalSummary = async (month?: string): Promise<BudgetSummary> => {
  const response = await api.get<SummaryResponse>("/budgets/personal/summary", {
    params: month ? { month } : undefined,
  });
  return response.data.data;
};

export const fetchGroupSummary = async (groupId: string, month?: string): Promise<BudgetSummary> => {
  const response = await api.get<SummaryResponse>(`/groups/${groupId}/budgets/summary`, {
    params: month ? { month } : undefined,
  });
  return response.data.data;
};

export const listPersonalBudgets = async (month?: string): Promise<PublicBudget[]> => {
  const response = await api.get<BudgetListResponse>("/budgets/personal", {
    params: month ? { month } : undefined,
  });
  return response.data.data.budgets;
};

export const createPersonalBudget = async (payload: CreateBudgetPayload): Promise<PublicBudget> => {
  const response = await api.post<BudgetResponse>("/budgets/personal", payload);
  return response.data.data.budget;
};

export const updatePersonalBudget = async (
  budgetId: string,
  payload: UpdateBudgetPayload,
): Promise<PublicBudget> => {
  const response = await api.patch<BudgetResponse>(`/budgets/personal/${budgetId}`, payload);
  return response.data.data.budget;
};

export const deletePersonalBudget = async (budgetId: string): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(`/budgets/personal/${budgetId}`);
};

export const setPersonalBudgetActive = async (
  budgetId: string,
  active: boolean,
): Promise<PublicBudget> => {
  const response = await api.post<BudgetResponse>(
    `/budgets/personal/${budgetId}/${active ? "resume" : "pause"}`,
  );
  return response.data.data.budget;
};

export const createGroupBudget = async (
  groupId: string,
  payload: CreateBudgetPayload,
): Promise<PublicBudget> => {
  const response = await api.post<BudgetResponse>(`/groups/${groupId}/budgets`, payload);
  return response.data.data.budget;
};

export const updateGroupBudget = async (
  groupId: string,
  budgetId: string,
  payload: UpdateBudgetPayload,
): Promise<PublicBudget> => {
  const response = await api.patch<BudgetResponse>(`/groups/${groupId}/budgets/${budgetId}`, payload);
  return response.data.data.budget;
};

export const deleteGroupBudget = async (groupId: string, budgetId: string): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(`/groups/${groupId}/budgets/${budgetId}`);
};

export const setGroupBudgetActive = async (
  groupId: string,
  budgetId: string,
  active: boolean,
): Promise<PublicBudget> => {
  const response = await api.post<BudgetResponse>(
    `/groups/${groupId}/budgets/${budgetId}/${active ? "resume" : "pause"}`,
  );
  return response.data.data.budget;
};
