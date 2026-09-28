import { Types } from "mongoose";
import { ApiError } from "../../utils/ApiError.js";
import { User } from "../auth/auth.model.js";
import { notify, onExpenseCommented } from "../notifications/notification.service.js";
import {
  activeGroupOwnerId,
  resolveGroupExpenseForRead,
  resolveGroupExpenseForWrite,
  resolvePersonalExpense,
} from "../expenses/expense.service.js";
import type { PaginatedResult } from "../common/pagination.js";
import { Comment, type CommentDocument } from "./comment.model.js";
import type { PublicComment } from "./comment.types.js";

/** Fallback when a user's record no longer exists (e.g. a deleted account). */
const UNKNOWN_AUTHOR_NAME = "Unknown";

/**
 * Resolve the CURRENT display name for a set of authors with a single query.
 * No name/email/avatar is ever stored on the comment, so renames are reflected
 * immediately and no snapshot can go stale.
 */
async function resolveAuthorNames(comments: CommentDocument[]): Promise<Map<string, string>> {
  const authorIds = [...new Set(comments.map((comment) => comment.author.toString()))];
  const names = new Map<string, string>();
  if (authorIds.length === 0) return names;

  const users = await User.find({ _id: { $in: authorIds } }).select("name").lean();
  for (const user of users) {
    names.set(user._id.toString(), user.name);
  }
  return names;
}

const toPublicComment = (
  comment: CommentDocument,
  authorName: string,
  canDelete: boolean,
): PublicComment => ({
  id: comment._id.toString(),
  group: comment.group ? comment.group.toString() : null,
  expense: comment.expense.toString(),
  author: { id: comment.author.toString(), name: authorName },
  body: comment.body,
  canDelete,
  createdAt: comment.createdAt.toISOString(),
  updatedAt: comment.updatedAt.toISOString(),
});

const canDeleteGroupComment = (comment: CommentDocument, actorId: string, ownerId: string | null): boolean =>
  comment.author.toString() === actorId || ownerId === actorId;

/** Personal expenses have exactly one possible author: their owner. */
const canDeletePersonalComment = (comment: CommentDocument, actorId: string): boolean =>
  comment.author.toString() === actorId;

const findGroupCommentOrThrow = async (
  groupId: string,
  expenseId: string,
  commentId: string,
): Promise<CommentDocument> => {
  const comment = await Comment.findOne({
    _id: commentId,
    expense: new Types.ObjectId(expenseId),
    group: new Types.ObjectId(groupId),
  });
  if (!comment) {
    throw new ApiError(404, "Comment not found");
  }
  return comment as unknown as CommentDocument;
};

const findPersonalCommentOrThrow = async (expenseId: string, commentId: string): Promise<CommentDocument> => {
  const comment = await Comment.findOne({
    _id: commentId,
    expense: new Types.ObjectId(expenseId),
    group: null,
  });
  if (!comment) {
    throw new ApiError(404, "Comment not found");
  }
  return comment as unknown as CommentDocument;
};

const serialize = async (
  comments: CommentDocument[],
  canDeleteFor: (comment: CommentDocument) => boolean,
): Promise<PublicComment[]> => {
  const names = await resolveAuthorNames(comments);
  return comments.map((comment) =>
    toPublicComment(
      comment,
      names.get(comment.author.toString()) ?? UNKNOWN_AUTHOR_NAME,
      canDeleteFor(comment),
    ),
  );
};

const listForExpense = async (
  expenseId: string,
  page: number,
  limit: number,
  skip: number,
  canDeleteFor: (comment: CommentDocument) => boolean,
): Promise<PaginatedResult<PublicComment>> => {
  const filter = { expense: new Types.ObjectId(expenseId) };
  const [total, docs] = await Promise.all([
    Comment.countDocuments(filter),
    Comment.find(filter).sort({ createdAt: 1, _id: 1 }).skip(skip).limit(limit),
  ]);

  const comments = docs as unknown as CommentDocument[];
  return {
    items: await serialize(comments, canDeleteFor),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
};

/* ------------------------------ group comments ---------------------------- */

/**
 * List the comments on a group expense. The expense gate is the expense
 * module's own read rule (active member, uniform 404, archived readable), so
 * comment visibility can never exceed expense visibility.
 */
export async function listGroupComments(
  groupId: string,
  expenseId: string,
  actorId: string,
  page: number,
  limit: number,
  skip: number,
): Promise<PaginatedResult<PublicComment>> {
  const { group, expense } = await resolveGroupExpenseForRead(groupId, expenseId, actorId);
  const ownerId = activeGroupOwnerId(group);
  return listForExpense(
    expense._id.toString(),
    page,
    limit,
    skip,
    (comment) => canDeleteGroupComment(comment, actorId, ownerId),
  );
}

/** Post a comment on a group expense. Any active member may comment. */
export async function createGroupComment(
  groupId: string,
  expenseId: string,
  actorId: string,
  body: string,
): Promise<PublicComment> {
  const { group, expense } = await resolveGroupExpenseForWrite(groupId, expenseId, actorId);

  const comment = (await Comment.create({
    group: group._id,
    expense: expense._id,
    author: new Types.ObjectId(actorId),
    body,
  })) as unknown as CommentDocument;

  await notify(
    onExpenseCommented(group, actorId, {
      commentId: comment._id.toString(),
      expenseId: expense._id.toString(),
      expenseTitle: expense.title,
    }),
  );

  const [publicComment] = await serialize([comment], () => true);
  return publicComment;
}

/**
 * Delete one group comment. Allowed for its author and for the active group
 * owner; admins have no moderation right. Deleting a comment never touches the
 * expense, so archived-group guards still apply first (409 on archived).
 */
export async function deleteGroupComment(
  groupId: string,
  expenseId: string,
  commentId: string,
  actorId: string,
): Promise<void> {
  const { group } = await resolveGroupExpenseForWrite(groupId, expenseId, actorId);
  const comment = await findGroupCommentOrThrow(groupId, expenseId, commentId);

  if (!canDeleteGroupComment(comment, actorId, activeGroupOwnerId(group))) {
    throw new ApiError(403, "Only the comment author or the group owner can delete this comment");
  }

  await Comment.deleteOne({ _id: comment._id });
}

/* ---------------------------- personal comments --------------------------- */

export async function listPersonalComments(
  ownerId: string,
  expenseId: string,
  page: number,
  limit: number,
  skip: number,
): Promise<PaginatedResult<PublicComment>> {
  const expense = await resolvePersonalExpense(ownerId, expenseId);
  return listForExpense(
    expense._id.toString(),
    page,
    limit,
    skip,
    (comment) => canDeletePersonalComment(comment, ownerId),
  );
}

export async function createPersonalComment(
  ownerId: string,
  expenseId: string,
  body: string,
): Promise<PublicComment> {
  const expense = await resolvePersonalExpense(ownerId, expenseId);

  // Personal expenses have no other participants, so there is nobody to notify.
  const comment = (await Comment.create({
    group: null,
    expense: expense._id,
    author: new Types.ObjectId(ownerId),
    body,
  })) as unknown as CommentDocument;

  const [publicComment] = await serialize([comment], () => true);
  return publicComment;
}

export async function deletePersonalComment(
  ownerId: string,
  expenseId: string,
  commentId: string,
): Promise<void> {
  await resolvePersonalExpense(ownerId, expenseId);
  const comment = await findPersonalCommentOrThrow(expenseId, commentId);

  if (!canDeletePersonalComment(comment, ownerId)) {
    throw new ApiError(403, "Only the comment author can delete this comment");
  }

  await Comment.deleteOne({ _id: comment._id });
}

/* ------------------------------ group cascade ----------------------------- */

/**
 * Remove every comment attached to a group's expenses during a permanent group
 * delete. Personal comments (`group: null`) are untouched. Voided expenses keep
 * their comments until this purge, and delivered notifications are historical
 * records that are never deleted.
 */
export async function deleteGroupCommentData(groupId: string): Promise<void> {
  await Comment.deleteMany({ group: new Types.ObjectId(groupId) });
}
