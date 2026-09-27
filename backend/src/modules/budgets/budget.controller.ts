import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiError } from "../../utils/ApiError.js";
import { requireObjectId } from "../common/guard.js";
import { currentMonthUtc } from "../analytics/analytics.service.js";
import { validateCreateBudget, validateMonthQuery, validateUpdateBudget } from "./budget.validation.js";
import {
  createGroupBudget,
  createPersonalBudget,
  deleteGroupBudget,
  deletePersonalBudget,
  getGroupBudget,
  getPersonalBudget,
  listGroupBudgets,
  listPersonalBudgets,
  setGroupBudgetActive,
  setPersonalBudgetActive,
  summarizeGroup,
  summarizePersonal,
  updateGroupBudget,
  updatePersonalBudget,
} from "./budget.service.js";

const requireUser = (req: Request): string => {
  if (!req.user) {
    throw new ApiError(401, "Authentication required");
  }
  return req.user.id;
};

const monthQuery = (req: Request): string =>
  validateMonthQuery(req.query.month, currentMonthUtc());

/* ------------------------------ personal budgets -------------------------- */

export const createPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const input = validateCreateBudget(req.body, "personal", currentMonthUtc());
  const budget = await createPersonalBudget(actorId, input);

  res.status(201).json({ success: true, message: "Budget created successfully", data: { budget } });
});

export const listPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const month = monthQuery(req);
  const budgets = await listPersonalBudgets(actorId, month);

  res.status(200).json({ success: true, message: "Budgets retrieved successfully", data: { month, budgets } });
});

export const summaryPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const month = monthQuery(req);
  const summary = await summarizePersonal(actorId, month);

  res.status(200).json({ success: true, message: "Budget summary retrieved successfully", data: summary });
});

export const getPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await getPersonalBudget(actorId, budgetId);

  res.status(200).json({ success: true, message: "Budget retrieved successfully", data: { budget } });
});

export const updatePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const input = validateUpdateBudget(req.body, currentMonthUtc());
  const budget = await updatePersonalBudget(actorId, budgetId, input);

  res.status(200).json({ success: true, message: "Budget updated successfully", data: { budget } });
});

export const deletePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  await deletePersonalBudget(actorId, budgetId);

  res.status(204).send();
});

export const pausePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await setPersonalBudgetActive(actorId, budgetId, false);

  res.status(200).json({ success: true, message: "Budget paused", data: { budget } });
});

export const resumePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await setPersonalBudgetActive(actorId, budgetId, true);

  res.status(200).json({ success: true, message: "Budget resumed", data: { budget } });
});

/* ------------------------------- group budgets ---------------------------- */

export const createGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const input = validateCreateBudget(req.body, "group", currentMonthUtc());
  const budget = await createGroupBudget(groupId, actorId, input);

  res.status(201).json({ success: true, message: "Budget created successfully", data: { budget } });
});

export const listGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const month = monthQuery(req);
  const budgets = await listGroupBudgets(groupId, actorId, month);

  res.status(200).json({ success: true, message: "Budgets retrieved successfully", data: { month, budgets } });
});

export const summaryGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const month = monthQuery(req);
  const summary = await summarizeGroup(groupId, actorId, month);

  res.status(200).json({ success: true, message: "Budget summary retrieved successfully", data: summary });
});

export const getGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await getGroupBudget(groupId, budgetId, actorId);

  res.status(200).json({ success: true, message: "Budget retrieved successfully", data: { budget } });
});

export const updateGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const input = validateUpdateBudget(req.body, currentMonthUtc());
  const budget = await updateGroupBudget(groupId, budgetId, actorId, input);

  res.status(200).json({ success: true, message: "Budget updated successfully", data: { budget } });
});

export const deleteGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  await deleteGroupBudget(groupId, budgetId, actorId);

  res.status(204).send();
});

export const pauseGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await setGroupBudgetActive(groupId, budgetId, actorId, false);

  res.status(200).json({ success: true, message: "Budget paused", data: { budget } });
});

export const resumeGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const budgetId = requireObjectId(req.params.budgetId, "Budget ID");
  const budget = await setGroupBudgetActive(groupId, budgetId, actorId, true);

  res.status(200).json({ success: true, message: "Budget resumed", data: { budget } });
});
