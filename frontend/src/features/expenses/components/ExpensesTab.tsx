import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Banner } from "../../../components/ui/Banner";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ErrorState } from "../../../components/ui/ErrorState";
import { Spinner } from "../../../components/ui/Spinner";
import { useToast } from "../../../components/ui/Toast";
import { formatDate, formatDateTime } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { getErrorMessage } from "../../../services/api";
import { listGroupMembers, type GroupRole } from "../../groups/api/groupsApi";
import {
  deleteGroupAttachment,
  deleteGroupExpense,
  getGroupAttachment,
  getGroupExpense,
  listGroupExpenses,
  uploadGroupAttachment,
  type PublicExpense,
  type SplitMethod,
} from "../api/expensesApi";
import {
  createGroupComment,
  deleteGroupComment,
  listGroupComments,
} from "../api/commentsApi";
import { ExpenseComments } from "./ExpenseComments";
import { ExpenseForm } from "./ExpenseForm";
import { ReceiptAttachment } from "./ReceiptAttachment";

const PAGE_SIZE = 20;

const SPLIT_LABELS: Record<SplitMethod, string> = {
  equal: "Equally",
  quantity: "By quantity",
  exact: "Exact amounts",
  percentage: "By percentage",
  shares: "By shares",
  itemwise: "By items",
};

interface ActiveMember {
  userId: string;
  name: string;
}

interface ExpensesTabProps {
  groupId: string;
  currency: string;
  archived: boolean;
  myRole: GroupRole | null;
  currentUserId: string | null;
  onGroupChanged: () => void;
}

export function ExpensesTab({
  groupId,
  currency,
  archived,
  myRole,
  currentUserId,
  onGroupChanged,
}: ExpensesTabProps) {
  const [members, setMembers] = useState<ActiveMember[] | null>(null);
  const [expenses, setExpenses] = useState<PublicExpense[]>([]);
  const [total, setTotal] = useState(0);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PublicExpense | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, PublicExpense>>({});
  const [voidTarget, setVoidTarget] = useState<PublicExpense | null>(null);
  const [isVoiding, setIsVoiding] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deepLinkNote, setDeepLinkNote] = useState<{ tone: "success" | "warning"; text: string } | null>(null);
  const [focusedExpenseId, setFocusedExpenseId] = useState<string | null>(null);
  const { addToast } = useToast();

  const [searchParams, setSearchParams] = useSearchParams();

  /* Deep link `?add=1` (mobile quick-add) auto-opens the create form once. */
  useEffect(() => {
    if (searchParams.get("add") === "1" && !creating && !editing) {
      setCreating(true);
      const params = new URLSearchParams(searchParams);
      params.delete("add");
      const query = params.toString();
      setSearchParams(query ? `?${query}` : {}, { replace: true });
    }
  }, [searchParams, creating, editing, setSearchParams]);

  const loadMembers = useCallback(async () => {
    try {
      const membersResult = await listGroupMembers(groupId);
      setMembers(membersResult.filter((member) => member.status === "active").map((member) => ({ userId: member.userId, name: member.name })));
    } catch (loadError) {
      setActionError(getErrorMessage(loadError));
    }
  }, [groupId]);

  const loadFirstPage = useCallback(async () => {
    setIsInitialLoading(true);
    setError(null);
    try {
      const result = await listGroupExpenses(groupId, { page: 1, limit: PAGE_SIZE });
      setExpenses(result.items);
      setTotal(result.total);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setIsInitialLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    void loadMembers();
    void loadFirstPage();
  }, [loadMembers, loadFirstPage]);

  /* Deep link `?comment=<expenseId>` (expense_comment notifications) opens the
     conversation on that expense. When the target is not on the first page the
     list pages forward until it appears, then expands it and explains why it was
     opened. The param is consumed so a refresh does not re-trigger the jump, and
     the list itself is only ever refetched from the backend (never filtered
     client-side). */
  const expensesRef = useRef<PublicExpense[]>([]);
  useEffect(() => {
    expensesRef.current = expenses;
  }, [expenses]);

  const deepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    const target = searchParams.get("comment");
    if (!target) {
      deepLinkRef.current = null;
      return undefined;
    }
    if (isInitialLoading || deepLinkRef.current === target) {
      return undefined;
    }
    deepLinkRef.current = target;

    let active = true;
    const consumeParam = () => {
      const params = new URLSearchParams(searchParams);
      params.delete("comment");
      const query = params.toString();
      setSearchParams(query ? `?${query}` : {}, { replace: true });
    };

    const openTarget = async () => {
      let collected = expensesRef.current;
      let page = Math.floor(collected.length / PAGE_SIZE) + 1;
      let found = collected.some((expense) => expense.id === target);
      try {
        while (!found) {
          const result = await listGroupExpenses(groupId, { page, limit: PAGE_SIZE });
          if (!active) {
            return;
          }
          const known = new Set(collected.map((expense) => expense.id));
          collected = [...collected, ...result.items.filter((expense) => !known.has(expense.id))];
          setExpenses(collected);
          setTotal(result.total);
          found = collected.some((expense) => expense.id === target);
          page += 1;
          if (page > result.totalPages) {
            break;
          }
        }
      } catch (loadError) {
        if (active) {
          setDeepLinkNote({ tone: "warning", text: getErrorMessage(loadError) });
          consumeParam();
        }
        return;
      }
      if (!active) {
        return;
      }
      if (!found) {
        setDeepLinkNote({ tone: "warning", text: "That expense is no longer in this group's list." });
        consumeParam();
        return;
      }
      /* Load the detail BEFORE consuming the param: updating the URL re-runs this
         effect, which cancels the in-flight work through the `active` guard. */
      try {
        const detail = await getGroupExpense(groupId, target);
        if (!active) {
          return;
        }
        setDetailCache((current) => ({ ...current, [target]: detail }));
      } catch (loadError) {
        if (!active) {
          return;
        }
        setActionError(getErrorMessage(loadError));
      }
      setDetailId(target);
      setFocusedExpenseId(target);
      setDeepLinkNote({ tone: "success", text: "Opened this expense from a notification." });
      consumeParam();
    };

    void openTarget();
    return () => {
      active = false;
    };
  }, [searchParams, isInitialLoading, groupId, setSearchParams]);

  const handleLoadMore = async () => {
    setIsLoadingMore(true);
    setActionError(null);
    try {
      const nextPage = Math.floor(expenses.length / PAGE_SIZE) + 1;
      const result = await listGroupExpenses(groupId, { page: nextPage, limit: PAGE_SIZE });
      setExpenses((current) => [...current, ...result.items]);
      setTotal(result.total);
    } catch (loadError) {
      setActionError(getErrorMessage(loadError));
    } finally {
      setIsLoadingMore(false);
    }
  };

  const refresh = useCallback(async () => {
    const wasEditing = editing !== null;
    setCreating(false);
    setEditing(null);
    setActionError(null);
    setVoidTarget(null);
    setIsVoiding(false);
    addToast(wasEditing ? "Expense updated." : "Expense added.", "success");
    await Promise.all([loadFirstPage(), loadMembers()]);
    onGroupChanged();
  }, [loadFirstPage, loadMembers, onGroupChanged, editing, addToast]);

  const updateDetailCache = useCallback((expenseId: string, updated: PublicExpense) => {
    setDetailCache((current) => ({ ...current, [expenseId]: updated }));
    setExpenses((current) => current.map((item) => (item.id === expenseId ? { ...item, attachment: updated.attachment } : item)));
  }, []);

  const handleDetailToggle = async (expenseId: string) => {
    if (detailId === expenseId) {
      setDetailId(null);
      setFocusedExpenseId(null);
      return;
    }
    setDetailId(expenseId);
    setFocusedExpenseId(null);
    if (detailCache[expenseId]) {
      return;
    }
    try {
      const detail = await getGroupExpense(groupId, expenseId);
      setDetailCache((current) => ({ ...current, [expenseId]: detail }));
    } catch (loadError) {
      setActionError(getErrorMessage(loadError));
    }
  };

  const handleVoid = async () => {
    if (!voidTarget) {
      return;
    }
    setIsVoiding(true);
    setActionError(null);
    try {
      await deleteGroupExpense(groupId, voidTarget.id);
      await loadFirstPage();
      setDetailId(null);
      addToast("Expense voided. It no longer counts toward balances.", "success");
      setVoidTarget(null);
      onGroupChanged();
    } catch (voidError) {
      setActionError(getErrorMessage(voidError));
      setVoidTarget(null);
    } finally {
      setIsVoiding(false);
    }
  };

  const memberName = (userId: string): string =>
    members?.find((member) => member.userId === userId)?.name ?? "Member";

  const canModify = (expense: PublicExpense): boolean =>
    !archived && (myRole === "owner" || expense.createdBy === currentUserId);

  if (error) {
    return <ErrorState message={error} onRetry={() => void loadFirstPage()} />;
  }

  if (isInitialLoading) {
    return <Spinner label="Loading expenses" />;
  }

  if ((creating || editing) && members) {
    return (
      <ExpenseForm
        groupId={groupId}
        members={members}
        currency={currency}
        currentUserId={currentUserId ?? ""}
        archived={archived}
        initial={editing}
        onCompleted={() => void refresh()}
        onCancel={() => {
          setCreating(false);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div>
      {actionError && <Banner tone="error">{actionError}</Banner>}
      {deepLinkNote && (
        <Banner tone={deepLinkNote.tone}>
          <span className="expense-comments__note">
            {deepLinkNote.text}
            <button
              className="btn btn--link btn--sm"
              type="button"
              onClick={() => setDeepLinkNote(null)}
            >
              Dismiss
            </button>
          </span>
        </Banner>
      )}

      {!archived && (
        <div className="members-toolbar">
          <button className="btn btn--sm" type="button" onClick={() => setCreating(true)}>
            Add expense
          </button>
        </div>
      )}
      {archived && (
        <p className="form-hint">
          This group is archived, so expenses are read-only. Add an expense before archiving to include it.
        </p>
      )}

      {expenses.length === 0 ? (
        <EmptyState
          title="No expenses yet"
          description={archived ? "This group has no recorded expenses." : "Add the first shared expense to start splitting."}
        />
      ) : (
        <>
          <ul className="rows">
            {expenses.map((expense) => {
              const expanded = detailId === expense.id;
              const detail = detailCache[expense.id];
              const shares = detail ? detail.participantShares : expense.participantShares;
              return (
                <li key={expense.id} className="expense-row">
                  <button className="row row--link expense-row__toggle" type="button" onClick={() => void handleDetailToggle(expense.id)} aria-expanded={expanded}>
                    <div className="row__body">
                      <p className="row__primary">{expense.title}</p>
                      <p className="row__secondary">
                        {memberName(expense.payerId)} paid · {formatDate(expense.expenseDate)}
                      </p>
                    </div>
                    <p className="row__meta expense-row__amount">
                      <span className="row__value">{formatMoney(expense.amountMinor, expense.currency)}</span>
                      <span className="badge badge--muted">{SPLIT_LABELS[expense.splitMethod] ?? expense.splitMethod}</span>
                      {expense.attachment && <span className="badge badge--accent">Receipt</span>}
                    </p>
                  </button>

                  {expanded && (
                    <div className="expense-row__detail">
                      {detail ? (
                        <>
                          <div className="expense-row__meta-grid">
                            <div>
                              <p className="form-hint">Split</p>
                              <p className="expense-row__meta-value">
                                {SPLIT_LABELS[detail.splitMethod] ?? detail.splitMethod}
                              </p>
                            </div>
                            <div>
                              <p className="form-hint">Created</p>
                              <p className="expense-row__meta-value">{formatDateTime(detail.createdAt)}</p>
                            </div>
                            <div>
                              <p className="form-hint">Updated</p>
                              <p className="expense-row__meta-value">{formatDateTime(detail.updatedAt)}</p>
                            </div>
                          </div>

                          <div className="expense-shares">
                            <p className="form-hint">Who owes what</p>
                            <ul className="rows expense-shares__list">
                              {shares.map((share) => (
                                <li key={share.userId} className="row">
                                  <p className="row__body row__primary">{memberName(share.userId)}</p>
                                  <p className={`row__meta ${share.amountMinor < 0 ? "money--negative" : ""}`}>
                                    <span className="row__value">{formatMoney(share.amountMinor, detail.currency)}</span>
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="expense-row__receipt">
                            <p className="form-hint">Receipt</p>
                            <ReceiptAttachment
                              attachment={detail.attachment}
                              canModify={canModify(detail)}
                              getBlob={() => getGroupAttachment(groupId, detail.id)}
                              onUpload={async (file) => {
                                const updated = await uploadGroupAttachment(groupId, detail.id, file);
                                updateDetailCache(detail.id, updated);
                              }}
                              onRemove={async () => {
                                const updated = await deleteGroupAttachment(groupId, detail.id);
                                updateDetailCache(detail.id, updated);
                              }}
                            />
                          </div>

                          <ExpenseComments
                            key={detail.id}
                            listComments={(params) => listGroupComments(groupId, detail.id, params)}
                            createComment={(commentBody) => createGroupComment(groupId, detail.id, { body: commentBody })}
                            deleteComment={(commentId) => deleteGroupComment(groupId, detail.id, commentId)}
                            readOnly={archived}
                            readOnlyHint="This group is archived, so its conversations are read-only."
                            currentUserId={currentUserId}
                            focused={focusedExpenseId === detail.id}
                            emptyDescription={
                              archived
                                ? "This archived expense has no comments."
                                : "Ask a question or add context for the group."
                            }
                          />

                          {canModify(detail) && (
                            <div className="expense-row__actions">
                              <button className="btn btn--ghost btn--sm" type="button" onClick={() => setEditing(detail)}>
                                Edit
                              </button>
                              <button className="btn btn--danger btn--sm" type="button" onClick={() => setVoidTarget(detail)}>
                                Void expense
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <Spinner label="Loading expense details" />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {expenses.length < total && (
            <div className="expenses-more">
              {isLoadingMore ? (
                <Spinner label="Loading more" />
              ) : (
                <button className="btn btn--secondary" type="button" onClick={() => void handleLoadMore()}>
                  Load more
                </button>
              )}
            </div>
          )}
        </>
      )}

      {voidTarget && (
        <ConfirmDialog
          open
          title={`Void “${voidTarget.title}”?`}
          message="Voiding removes this expense from balances and history immediately. This cannot be undone from the app."
          confirmLabel="Void expense"
          busy={isVoiding}
          onConfirm={() => void handleVoid()}
          onCancel={() => setVoidTarget(null)}
        />
      )}
    </div>
  );
}