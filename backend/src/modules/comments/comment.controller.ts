import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiError } from "../../utils/ApiError.js";
import { requireObjectId } from "../common/guard.js";
import { parsePagination } from "../common/pagination.js";
import { validateCreateComment } from "./comment.validation.js";
import {
  createGroupComment,
  createPersonalComment,
  deleteGroupComment,
  deletePersonalComment,
  listGroupComments,
  listPersonalComments,
} from "./comment.service.js";

const requireUser = (req: Request): string => {
  if (!req.user) {
    throw new ApiError(401, "Authentication required");
  }
  return req.user.id;
};

/* ------------------------------ group comments ---------------------------- */

export const listGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
  const result = await listGroupComments(groupId, expenseId, actorId, page, limit, skip);

  res.status(200).json({ success: true, message: "Comments retrieved successfully", data: result });
});

export const createGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const input = validateCreateComment(req.body);
  const comment = await createGroupComment(groupId, expenseId, actorId, input.body);

  res.status(201).json({ success: true, message: "Comment added successfully", data: { comment } });
});

export const deleteGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const commentId = requireObjectId(req.params.commentId, "Comment ID");
  await deleteGroupComment(groupId, expenseId, commentId, actorId);

  res.status(200).json({ success: true, message: "Comment deleted successfully", data: null });
});

/* ---------------------------- personal comments --------------------------- */

export const listPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>);
  const result = await listPersonalComments(actorId, expenseId, page, limit, skip);

  res.status(200).json({ success: true, message: "Comments retrieved successfully", data: result });
});

export const createPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const input = validateCreateComment(req.body);
  const comment = await createPersonalComment(actorId, expenseId, input.body);

  res.status(201).json({ success: true, message: "Comment added successfully", data: { comment } });
});

export const deletePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const expenseId = requireObjectId(req.params.expenseId, "Expense ID");
  const commentId = requireObjectId(req.params.commentId, "Comment ID");
  await deletePersonalComment(actorId, expenseId, commentId);

  res.status(200).json({ success: true, message: "Comment deleted successfully", data: null });
});
