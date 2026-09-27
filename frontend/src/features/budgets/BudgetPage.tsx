import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Banner } from "../../components/ui/Banner";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorState } from "../../components/ui/ErrorState";
import { Icon } from "../../components/ui/Icon";
import { Skeleton } from "../../components/ui/Skeleton";
import { Spinner } from "../../components/ui/Spinner";
import { useToast } from "../../components/ui/Toast";
import { getErrorMessage } from "../../services/api";
import { useAuth } from "../auth/useAuth";
import { listGroups, type PublicGroup } from "../groups/api/groupsApi";
import type { BudgetProgress, PublicBudget } from "./api/budgetsApi";
import { BudgetFormModal } from "./components/BudgetFormModal";
import { BudgetOverview } from "./components/BudgetOverview";
import { BudgetRow } from "./components/BudgetRow";
import { useBudgets, type BudgetScope } from "./hooks/useBudgets";
import { currentMonthKey, formatMonthLabel, isMonthKey, shiftMonthKey } from "./lib/month";
import "./budgets.css";

const PERSONAL = "personal";

/**
 * Budget Planner — one screen for a single scope + month.
 *
 * The scope and month live in the URL (`?scope=group&groupId=…&month=YYYY-MM`)
 * so budget alert deep links land on the exact month/group that triggered them
 * and a shared link reproduces the same view. Everything numeric comes from the
 * backend summary; this page only formats and gathers intent.
 */
export function BudgetPage() {
  const { addToast } = useToast();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const requestedScope = searchParams.get("scope");
  const requestedMonth = searchParams.get("month");
  const requestedGroupId = searchParams.get("groupId");

  const [selected, setSelected] = useState<string>(() =>
    requestedScope === "group" && requestedGroupId ? requestedGroupId : PERSONAL,
  );
  const [month, setMonth] = useState<string>(() =>
    requestedMonth && isMonthKey(requestedMonth) ? requestedMonth : currentMonthKey(),
  );

  const [groups, setGroups] = useState<PublicGroup[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PublicBudget | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BudgetProgress | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listGroups()
      .then((result) => {
        if (!cancelled) {
          setGroups(result);
          setGroupsError(null);
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setGroupsError(getErrorMessage(loadError));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedGroup = selected === PERSONAL ? null : groups?.find((group) => group.id === selected) ?? null;
  /** A deep link can name a group the user is no longer in — avoid a doomed request. */
  const unknownGroup = groups !== null && selected !== PERSONAL && selectedGroup === null;
  const isPersonal = selected === PERSONAL;

  const scope = useMemo<BudgetScope | null>(() => {
    if (isPersonal) {
      return { type: "personal" };
    }
    if (unknownGroup) {
      return null;
    }
    return { type: "group", groupId: selected };
  }, [isPersonal, unknownGroup, selected]);

  const { summary, error, reload, create, update, remove, setActive } = useBudgets(scope, month);

  // Keep the URL in step with the view (deep links stay canonical, no history spam).
  useEffect(() => {
    const next = new URLSearchParams();
    if (!isPersonal) {
      next.set("scope", "group");
      next.set("groupId", selected);
    }
    if (month !== currentMonthKey()) {
      next.set("month", month);
    }
    setSearchParams(next, { replace: true });
  }, [isPersonal, selected, month, setSearchParams]);

  useEffect(() => {
    setFormOpen(false);
    setEditing(null);
    setActionError(null);
    setDeleteTarget(null);
  }, [selected, month]);

  const scopeLabel = isPersonal ? "Personal" : selectedGroup?.name ?? "Group";
  const currency = selectedGroup?.currency ?? "INR";
  const readOnly = selectedGroup?.archived === true;
  /**
   * Mirrors the backend rule (group creator or role-owner manages group
   * budgets) so the button is not a trap; the server still decides.
   */
  const canCreate =
    !readOnly &&
    (isPersonal || selectedGroup?.createdBy === user?.id || selectedGroup?.myRole === "owner");

  const handleToggle = async (budget: BudgetProgress) => {
    setBusyId(budget.id);
    setActionError(null);
    try {
      await setActive(budget.id, !budget.active);
      addToast(budget.active ? "Budget paused — alerts stopped for it." : "Budget resumed.", "success");
    } catch (toggleError) {
      setActionError(getErrorMessage(toggleError));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) {
      return;
    }
    setIsDeleting(true);
    setActionError(null);
    try {
      await remove(deleteTarget.id);
      addToast("Budget deleted. Alerts already sent were kept.", "success");
      setDeleteTarget(null);
    } catch (deleteError) {
      setActionError(getErrorMessage(deleteError));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (budget: BudgetProgress) => {
    setEditing(budget);
    setFormOpen(true);
  };

  const renderBudgets = () => {
    if (error) {
      return <ErrorState message={error} onRetry={() => void reload()} />;
    }
    if (summary === null) {
      return <Spinner label="Loading budgets" />;
    }
    if (summary.budgets.length === 0) {
      return (
        <EmptyState
          title="No budgets for this month"
          description="Set one limit per category — MAVI fills in the spend, remaining amount and status for you."
          icon="wallet"
        />
      );
    }
    return (
      <ul className="rows budget-list">
        {summary.budgets.map((budget) => (
          <BudgetRow
            key={budget.id}
            budget={budget}
            currency={currency}
            busy={busyId === budget.id}
            readOnly={readOnly}
            onEdit={() => openEdit(budget)}
            onToggleActive={() => void handleToggle(budget)}
            onDelete={() => setDeleteTarget(budget)}
          />
        ))}
      </ul>
    );
  };

  return (
    <div className="app-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Budget Planner</h1>
          <p className="page-subtitle">One monthly limit per category, tracked against real spending.</p>
        </div>
      </header>

      {groupsError && <Banner tone="error">{groupsError}</Banner>}
      {actionError && <Banner tone="error">{actionError}</Banner>}

      {groups === null && !groupsError ? (
        <Skeleton variant="card" />
      ) : (
        <>
          <div className="budget-toolbar">
            <div className="field budget-toolbar__scope">
              <label htmlFor="budget-scope">Showing</label>
              <select
                id="budget-scope"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value={PERSONAL}>Personal</option>
                {groups?.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                    {group.archived ? " (archived)" : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="budget-month" role="group" aria-label="Month">
              <button
                className="icon-btn icon-btn--ghost"
                type="button"
                aria-label="Previous month"
                onClick={() => setMonth((current) => shiftMonthKey(current, -1))}
              >
                <Icon name="chevron-left" size={17} />
              </button>
              <p className="budget-month__label">
                <Icon name="calendar" size={15} aria-hidden="true" />
                {formatMonthLabel(month)}
              </p>
              <button
                className="icon-btn icon-btn--ghost"
                type="button"
                aria-label="Next month"
                onClick={() => setMonth((current) => shiftMonthKey(current, 1))}
              >
                <Icon name="chevron-right" size={17} />
              </button>
              {month !== currentMonthKey() && (
                <button className="btn btn--ghost btn--sm" type="button" onClick={() => setMonth(currentMonthKey())}>
                  This month
                </button>
              )}
            </div>

            {canCreate && (
              <button className="btn btn--sm" type="button" disabled={summary === null} onClick={openCreate}>
                <Icon name="plus" size={16} /> New budget
              </button>
            )}
          </div>

          {unknownGroup && (
            <Banner tone="error">
              That group budget is not available to you. Pick another scope to keep planning.
            </Banner>
          )}

          {readOnly && <p className="form-hint">This group is archived, so its budgets are read-only.</p>}
          {!readOnly && !isPersonal && !canCreate && (
            <p className="form-hint">
              You can see this group&apos;s budgets. Only the budget creator, the group creator or the group owner
              can add or change them.
            </p>
          )}

          {!unknownGroup && summary !== null && <BudgetOverview summary={summary} currency={currency} />}

          <section className="card">
            <div className="card__header">
              <h2 className="card__title">Budgets</h2>
              <p className="card__title-hint">{scopeLabel} · {formatMonthLabel(month)}</p>
            </div>
            {renderBudgets()}
          </section>
        </>
      )}

      {formOpen && (
        <BudgetFormModal
          key={editing?.id ?? "new"}
          open
          month={month}
          scopeLabel={scopeLabel}
          initial={editing}
          onCreate={create}
          onUpdate={update}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
          onSaved={() => {
            setFormOpen(false);
            setEditing(null);
            addToast(editing ? "Budget updated." : "Budget created.", "success");
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          open
          title={`Delete the ${deleteTarget.category} budget?`}
          message={`The ${formatMonthLabel(deleteTarget.month)} limit is removed. Alerts already sent are kept. This cannot be undone.`}
          confirmLabel="Delete budget"
          busy={isDeleting}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
