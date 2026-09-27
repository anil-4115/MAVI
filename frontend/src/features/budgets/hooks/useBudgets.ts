import { useCallback, useEffect, useState } from "react";
import { getErrorMessage } from "../../../services/api";
import {
  createGroupBudget,
  createPersonalBudget,
  deleteGroupBudget,
  deletePersonalBudget,
  fetchGroupSummary,
  fetchPersonalSummary,
  setGroupBudgetActive,
  setPersonalBudgetActive,
  updateGroupBudget,
  updatePersonalBudget,
  type BudgetSummary,
  type CreateBudgetPayload,
  type UpdateBudgetPayload,
} from "../api/budgetsApi";

export type BudgetScope = { type: "personal" } | { type: "group"; groupId: string };

/**
 * Loads and mutates budgets for a single scope + month. The screen renders the
 * backend summary as-is: after any mutation the summary is refetched so spend,
 * remaining, percent and status stay server-derived (the client never
 * recomputes a threshold or a total).
 */
export function useBudgets(scope: BudgetScope | null, month: string) {
  const [summary, setSummary] = useState<BudgetSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!scope) {
      setSummary(null);
      setError(null);
      return;
    }
    setError(null);
    setSummary(null);
    try {
      const next =
        scope.type === "personal"
          ? await fetchPersonalSummary(month)
          : await fetchGroupSummary(scope.groupId, month);
      setSummary(next);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  }, [scope, month]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create = useCallback(
    async (payload: CreateBudgetPayload): Promise<void> => {
      if (!scope) {
        throw new Error("No budget scope selected");
      }
      if (scope.type === "personal") {
        await createPersonalBudget(payload);
      } else {
        await createGroupBudget(scope.groupId, payload);
      }
      await reload();
    },
    [scope, reload],
  );

  const update = useCallback(
    async (budgetId: string, payload: UpdateBudgetPayload): Promise<void> => {
      if (!scope) {
        throw new Error("No budget scope selected");
      }
      if (scope.type === "personal") {
        await updatePersonalBudget(budgetId, payload);
      } else {
        await updateGroupBudget(scope.groupId, budgetId, payload);
      }
      await reload();
    },
    [scope, reload],
  );

  const remove = useCallback(
    async (budgetId: string): Promise<void> => {
      if (!scope) {
        throw new Error("No budget scope selected");
      }
      if (scope.type === "personal") {
        await deletePersonalBudget(budgetId);
      } else {
        await deleteGroupBudget(scope.groupId, budgetId);
      }
      await reload();
    },
    [scope, reload],
  );

  const setActive = useCallback(
    async (budgetId: string, active: boolean): Promise<void> => {
      if (!scope) {
        throw new Error("No budget scope selected");
      }
      if (scope.type === "personal") {
        await setPersonalBudgetActive(budgetId, active);
      } else {
        await setGroupBudgetActive(scope.groupId, budgetId, active);
      }
      await reload();
    },
    [scope, reload],
  );

  return { summary, error, reload, create, update, remove, setActive };
}
