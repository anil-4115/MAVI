import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "../../../components/ui/Avatar";
import { Banner } from "../../../components/ui/Banner";
import { ConfirmDialog } from "../../../components/ui/ConfirmDialog";
import { Spinner } from "../../../components/ui/Spinner";
import { useToast } from "../../../components/ui/Toast";
import { formatRelativeTime } from "../../../lib/format";
import type { PaginatedResult } from "../../../lib/types";
import { getErrorMessage } from "../../../services/api";
import {
  COMMENT_BODY_MAX_LENGTH,
  type ListCommentsParams,
  type PublicComment,
} from "../api/commentsApi";

const PAGE_SIZE = 20;

interface ExpenseCommentsProps {
  /** Load one page of comments. The backend returns them oldest-first. */
  listComments: (params: ListCommentsParams) => Promise<PaginatedResult<PublicComment>>;
  createComment: (body: string) => Promise<PublicComment>;
  deleteComment: (commentId: string) => Promise<void>;
  /** Archived groups: the conversation stays readable but is not writable. */
  readOnly?: boolean;
  readOnlyHint?: string;
  /** Current user, used only to label their own comments "You". */
  currentUserId?: string | null;
  /**
   * Deep-link focus: scrolls the conversation into view and highlights it once
   * the first page has rendered (used by the `?comment=<expenseId>` link).
   */
  focused?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
}

/**
 * Conversation for one expense (group or personal). Comments are immutable
 * once written, so this is deliberately just a read list, a composer and a
 * delete action: no edit affordance exists anywhere in the component.
 *
 * `canDelete` is rendered exactly as the backend computed it (author, plus the
 * active group owner for group expenses) — the client never re-derives the
 * rule, so the UI cannot drift from the server. Newest comments are appended
 * locally on create (oldest-first ordering means the server's next page would
 * contain exactly the same item) and removals are applied locally, keeping the
 * expanded page position instead of resetting the conversation.
 */
export function ExpenseComments({
  listComments,
  createComment,
  deleteComment,
  readOnly = false,
  readOnlyHint = "This expense is read-only, so its conversation cannot be changed.",
  currentUserId = null,
  focused = false,
  emptyTitle = "No comments yet",
  emptyDescription = "Ask a question or add context for the group.",
}: ExpenseCommentsProps) {
  const [comments, setComments] = useState<PublicComment[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [body, setBody] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PublicComment | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const { addToast } = useToast();

  const listRef = useRef(listComments);
  const createRef = useRef(createComment);
  const deleteRef = useRef(deleteComment);
  useEffect(() => {
    listRef.current = listComments;
    createRef.current = createComment;
    deleteRef.current = deleteComment;
  });

  const listRefElement = useRef<HTMLDivElement | null>(null);

  const loadFirst = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setActionError(null);
    try {
      const result = await listRef.current({ page: 1, limit: PAGE_SIZE });
      setComments(result.items);
      setTotal(result.total);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst, reloadKey]);

  /* Deep link: bring the conversation into view once its first page exists. */
  useEffect(() => {
    if (focused && !isLoading && !error) {
      listRefElement.current?.scrollIntoView({ block: "nearest" });
    }
  }, [focused, isLoading, error]);

  const handleLoadMore = async () => {
    if (isLoadingMore) {
      return;
    }
    setIsLoadingMore(true);
    setActionError(null);
    const nextPage = Math.floor(comments.length / PAGE_SIZE) + 1;
    try {
      const result = await listRef.current({ page: nextPage, limit: PAGE_SIZE });
      /* De-duplicate so a local delete can never duplicate a boundary row. */
      setComments((current) => {
        const known = new Set(current.map((comment) => comment.id));
        return [...current, ...result.items.filter((comment) => !known.has(comment.id))];
      });
      setTotal(result.total);
    } catch (loadError) {
      setActionError(getErrorMessage(loadError));
    } finally {
      setIsLoadingMore(false);
    }
  };

  /* The backend validates the TRIMMED body, so the counter and the limit are
     measured on the same value — otherwise trailing spaces would block a post the
     server would happily accept. */
  const trimmed = body.trim();
  const isOverLimit = trimmed.length > COMMENT_BODY_MAX_LENGTH;
  const canSubmit = trimmed.length > 0 && !isOverLimit && !isSubmitting;

  const handleSubmit = async () => {
    if (trimmed.length === 0) {
      setActionError("Write a comment before posting.");
      return;
    }
    if (isOverLimit) {
      setActionError(`Comments are limited to ${COMMENT_BODY_MAX_LENGTH} characters.`);
      return;
    }
    setIsSubmitting(true);
    setActionError(null);
    try {
      const created = await createRef.current(trimmed);
      setComments((current) => [...current, created]);
      setTotal((current) => current + 1);
      setBody("");
      addToast("Comment posted.", "success");
    } catch (submitError) {
      setActionError(getErrorMessage(submitError));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (canSubmit) {
        void handleSubmit();
      }
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) {
      return;
    }
    setIsDeleting(true);
    setActionError(null);
    try {
      await deleteRef.current(deleteTarget.id);
      setComments((current) => current.filter((comment) => comment.id !== deleteTarget.id));
      setTotal((current) => Math.max(0, current - 1));
      setDeleteTarget(null);
      addToast("Comment deleted.", "success");
    } catch (deleteError) {
      setActionError(getErrorMessage(deleteError));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <section
      className={`expense-comments${focused ? " expense-comments--focused" : ""}`}
      aria-label="Comments"
    >
      <div className="expense-comments__head" ref={listRefElement}>
        <h4 className="expense-comments__title">Comments</h4>
        {!isLoading && !error && (
          <p className="expense-comments__count">
            {total === 1 ? "1 comment" : `${total} comments`}
          </p>
        )}
      </div>

      {error && (
        <div className="expense-comments__error">
          <Banner tone="error">{error}</Banner>
          <button
            className="btn btn--secondary btn--sm"
            type="button"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      )}

      {!error && isLoading && <Spinner label="Loading comments" />}

      {!error && !isLoading && (
        <>
          {comments.length === 0 ? (
            <p className="expense-comments__empty">
              <span className="expense-comments__empty-title">{emptyTitle}</span>
              <span className="expense-comments__empty-description">{emptyDescription}</span>
            </p>
          ) : (
            <ul className="expense-comments__list">
              {comments.map((comment) => (
                <li key={comment.id} className="expense-comment">
                  <Avatar name={comment.author.name} size="sm" className="expense-comment__avatar" />
                  <div className="expense-comment__body">
                    <p className="expense-comment__meta">
                      <span className="expense-comment__author">
                        {currentUserId && currentUserId === comment.author.id
                          ? "You"
                          : comment.author.name}
                      </span>
                      <span className="expense-comment__time">
                        {formatRelativeTime(comment.createdAt)}
                      </span>
                    </p>
                    <p className="expense-comment__text">{comment.body}</p>
                  </div>
                  {comment.canDelete && !readOnly && (
                    <button
                      className="btn btn--ghost btn--sm expense-comment__delete"
                      type="button"
                      onClick={() => setDeleteTarget(comment)}
                    >
                      Delete
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {comments.length < total && (
            <div className="expense-comments__more">
              {isLoadingMore ? (
                <Spinner label="Loading more comments" />
              ) : (
                <button
                  className="btn btn--secondary btn--sm"
                  type="button"
                  onClick={() => void handleLoadMore()}
                >
                  Load more comments
                </button>
              )}
            </div>
          )}

          {actionError && <Banner tone="error">{actionError}</Banner>}

          {readOnly ? (
            <p className="form-hint expense-comments__readonly">{readOnlyHint}</p>
          ) : (
            <div className="expense-comments__composer">
              <div className={`field${isOverLimit ? " field--invalid" : ""}`}>
                <label htmlFor="expense-comment-body">Add a comment</label>
                <textarea
                  id="expense-comment-body"
                  value={body}
                  rows={2}
                  maxLength={COMMENT_BODY_MAX_LENGTH * 2}
                  placeholder="Share a detail, ask a question…"
                  onChange={(event) => setBody(event.target.value)}
                  onKeyDown={handleKeyDown}
                />
                {isOverLimit && (
                  <p className="field__error">
                    Comments are limited to {COMMENT_BODY_MAX_LENGTH} characters.
                  </p>
                )}
              </div>
              <div className="expense-comments__composer-actions">
                <p
                  className={`expense-comments__counter${
                    isOverLimit ? " expense-comments__counter--over" : ""
                  }`}
                >
                  {trimmed.length}/{COMMENT_BODY_MAX_LENGTH}
                </p>
                <button
                  className="btn btn--sm"
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => void handleSubmit()}
                >
                  {isSubmitting ? "Posting…" : "Post comment"}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {deleteTarget && (
        <ConfirmDialog
          open
          title="Delete this comment?"
          message="This permanently removes the comment from the conversation and cannot be undone from the app."
          confirmLabel="Delete comment"
          busy={isDeleting}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </section>
  );
}
