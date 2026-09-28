import type { ApiEnvelope, PaginatedResult } from "../../../lib/types";
import api from "../../../services/api";

/**
 * Expense comment API (backend H.13). Comments live on a single expense — group
 * or personal — and are the smallest possible scope: read, create and delete.
 * There is no edit endpoint, so the UI never offers one.
 *
 * `canDelete` is computed by the backend (author, plus the active group owner
 * for group expenses) and is rendered as delivered: the frontend never
 * re-derives the rule. Every endpoint enforces its own authorization, so a
 * forbidden response is a normal error to surface, not a client-side check.
 */

export const COMMENT_BODY_MAX_LENGTH = 300;

/** Safe author projection (mirrors backend PublicCommentAuthor). */
export interface PublicCommentAuthor {
  id: string;
  name: string;
}

/** Safe, serialized comment (mirrors backend PublicComment). */
export interface PublicComment {
  id: string;
  group: string | null;
  expense: string;
  author: PublicCommentAuthor;
  body: string;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListCommentsParams {
  page?: number;
  limit?: number;
}

export interface CreateCommentPayload {
  body: string;
}

type CommentResponse = ApiEnvelope<{ comment: PublicComment }>;
type CommentListResponse = ApiEnvelope<PaginatedResult<PublicComment>>;

export const listGroupComments = async (
  groupId: string,
  expenseId: string,
  params: ListCommentsParams = {}
): Promise<PaginatedResult<PublicComment>> => {
  const response = await api.get<CommentListResponse>(
    `/groups/${groupId}/expenses/${expenseId}/comments`,
    { params }
  );
  return response.data.data;
};

export const createGroupComment = async (
  groupId: string,
  expenseId: string,
  payload: CreateCommentPayload
): Promise<PublicComment> => {
  const response = await api.post<CommentResponse>(
    `/groups/${groupId}/expenses/${expenseId}/comments`,
    payload
  );
  return response.data.data.comment;
};

export const deleteGroupComment = async (
  groupId: string,
  expenseId: string,
  commentId: string
): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(
    `/groups/${groupId}/expenses/${expenseId}/comments/${commentId}`
  );
};

export const listPersonalComments = async (
  expenseId: string,
  params: ListCommentsParams = {}
): Promise<PaginatedResult<PublicComment>> => {
  const response = await api.get<CommentListResponse>(`/expenses/personal/${expenseId}/comments`, {
    params,
  });
  return response.data.data;
};

export const createPersonalComment = async (
  expenseId: string,
  payload: CreateCommentPayload
): Promise<PublicComment> => {
  const response = await api.post<CommentResponse>(
    `/expenses/personal/${expenseId}/comments`,
    payload
  );
  return response.data.data.comment;
};

export const deletePersonalComment = async (expenseId: string, commentId: string): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(`/expenses/personal/${expenseId}/comments/${commentId}`);
};
