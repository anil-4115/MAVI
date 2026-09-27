import { ApiError } from "../../utils/ApiError.js";
import { SPENDING_CATEGORIES, type SpendingCategory } from "../analytics/analytics.types.js";
import { isValidMonth } from "./budget.logic.js";
import type { BudgetScope } from "./budget.types.js";

const parseMonth = (value: unknown, fallback: string): string => {
  if (value === undefined || value === null || value === "") return fallback;
  if (!isValidMonth(value)) {
    throw new ApiError(400, "Month must be in YYYY-MM format");
  }
  return value;
};

/** Validate an optional `?month=` query value; empty/missing -> fallback. */
export function validateMonthQuery(value: unknown, fallback: string): string {
  return parseMonth(value, fallback);
}

const parseCategory = (value: unknown): SpendingCategory => {
  if (typeof value !== "string" || !(SPENDING_CATEGORIES as readonly string[]).includes(value)) {
    throw new ApiError(400, `Category must be one of: ${SPENDING_CATEGORIES.join(", ")}`);
  }
  return value as SpendingCategory;
};

const parseAmountMinor = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, "Budget amount must be a positive whole amount in minor units");
  }
  return value;
};

/* ---------------------------------- create -------------------------------- */

export interface CreateBudgetInput {
  month: string;
  category: SpendingCategory;
  amountMinor: number;
}

/**
 * Validate a create payload for the given scope ("personal" route vs
 * "/groups/:groupId/budgets" route). `defaultMonth` is the current UTC month
 * when the client omits `month`.
 */
export function validateCreateBudget(
  body: unknown,
  scope: BudgetScope,
  defaultMonth: string,
): CreateBudgetInput {
  const record = (body ?? {}) as Record<string, unknown>;
  if (scope === "personal" && record.groupId !== undefined && record.groupId !== null) {
    throw new ApiError(400, "Personal budgets cannot belong to a group");
  }
  return {
    month: parseMonth(record.month, defaultMonth),
    category: parseCategory(record.category),
    amountMinor: parseAmountMinor(record.amountMinor),
  };
}

/* ---------------------------------- update -------------------------------- */

export interface UpdateBudgetInput {
  month?: string;
  category?: SpendingCategory;
  amountMinor?: number;
}

/** At least one editable field; scope/owner/active changes go elsewhere. */
export function validateUpdateBudget(body: unknown, defaultMonth: string): UpdateBudgetInput {
  const record = (body ?? {}) as Record<string, unknown>;

  if (
    record.scope !== undefined ||
    record.group !== undefined ||
    record.groupId !== undefined ||
    record.owner !== undefined ||
    record.active !== undefined
  ) {
    throw new ApiError(400, "A budget cannot change scope, group, owner, or active state");
  }

  const input: UpdateBudgetInput = {};
  if (record.month !== undefined && record.month !== null) input.month = parseMonth(record.month, defaultMonth);
  if (record.category !== undefined && record.category !== null) input.category = parseCategory(record.category);
  if (record.amountMinor !== undefined && record.amountMinor !== null) {
    input.amountMinor = parseAmountMinor(record.amountMinor);
  }

  if (Object.keys(input).length === 0) {
    throw new ApiError(400, "Provide at least one field to update");
  }

  return input;
}
