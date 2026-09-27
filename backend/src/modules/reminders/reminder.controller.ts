import type { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiError } from "../../utils/ApiError.js";
import { requireObjectId } from "../common/guard.js";
import type { GenerateNowResult } from "./reminder.types.js";
import { validateCreateReminder, validateUpdateReminder } from "./reminder.validation.js";
import {
  createGroupReminder,
  createPersonalReminder,
  deleteGroupReminder,
  deletePersonalReminder,
  generateGroupReminderNow,
  generatePersonalReminderNow,
  getGroupReminder,
  getPersonalReminder,
  listGroupReminders,
  listPersonalReminders,
  setGroupReminderActive,
  setPersonalReminderActive,
  updateGroupReminder,
  updatePersonalReminder,
} from "./reminder.service.js";

const requireUser = (req: Request): string => {
  if (!req.user) {
    throw new ApiError(401, "Authentication required");
  }
  return req.user.id;
};

const respondGenerateNow = (res: Response, result: GenerateNowResult): void => {
  const message = result.delivered
    ? "Reminder notification sent"
    : result.skipped
      ? "Reminder window has not been reached"
      : "Reminder is no longer relevant and was deactivated";
  res.status(200).json({ success: true, message, data: { result } });
};

/* ------------------------------ personal reminders ------------------------- */

export const createPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const input = validateCreateReminder(req.body, "personal");
  const reminder = await createPersonalReminder(actorId, input);

  res.status(201).json({ success: true, message: "Reminder created successfully", data: { reminder } });
});

export const listPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminders = await listPersonalReminders(actorId);

  res.status(200).json({ success: true, message: "Reminders retrieved successfully", data: { reminders } });
});

export const getPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await getPersonalReminder(actorId, reminderId);

  res.status(200).json({ success: true, message: "Reminder retrieved successfully", data: { reminder } });
});

export const updatePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminderDoc = await getPersonalReminder(actorId, reminderId);
  const input = validateUpdateReminder(req.body, reminderDoc.type);
  const reminder = await updatePersonalReminder(actorId, reminderId, input);

  res.status(200).json({ success: true, message: "Reminder updated successfully", data: { reminder } });
});

export const deletePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  await deletePersonalReminder(actorId, reminderId);

  res.status(200).json({ success: true, message: "Reminder deleted successfully", data: null });
});

export const pausePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await setPersonalReminderActive(actorId, reminderId, false);

  res.status(200).json({ success: true, message: "Reminder paused", data: { reminder } });
});

export const resumePersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await setPersonalReminderActive(actorId, reminderId, true);

  res.status(200).json({ success: true, message: "Reminder resumed", data: { reminder } });
});

export const generateNowPersonal = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const result = await generatePersonalReminderNow(actorId, reminderId);
  respondGenerateNow(res, result);
});

/* ------------------------------- group reminders --------------------------- */

export const createGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const input = validateCreateReminder(req.body, "group");
  const reminder = await createGroupReminder(groupId, actorId, input);

  res.status(201).json({ success: true, message: "Reminder created successfully", data: { reminder } });
});

export const listGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminders = await listGroupReminders(groupId, actorId);

  res.status(200).json({ success: true, message: "Reminders retrieved successfully", data: { reminders } });
});

export const getGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await getGroupReminder(groupId, reminderId, actorId);

  res.status(200).json({ success: true, message: "Reminder retrieved successfully", data: { reminder } });
});

export const updateGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminderDoc = await getGroupReminder(groupId, reminderId, actorId);
  const input = validateUpdateReminder(req.body, reminderDoc.type);
  const reminder = await updateGroupReminder(groupId, reminderId, actorId, input);

  res.status(200).json({ success: true, message: "Reminder updated successfully", data: { reminder } });
});

export const deleteGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  await deleteGroupReminder(groupId, reminderId, actorId);

  res.status(200).json({ success: true, message: "Reminder deleted successfully", data: null });
});

export const pauseGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await setGroupReminderActive(groupId, reminderId, actorId, false);

  res.status(200).json({ success: true, message: "Reminder paused", data: { reminder } });
});

export const resumeGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const reminder = await setGroupReminderActive(groupId, reminderId, actorId, true);

  res.status(200).json({ success: true, message: "Reminder resumed", data: { reminder } });
});

export const generateNowGroup = asyncHandler(async (req: Request, res: Response) => {
  const actorId = requireUser(req);
  const groupId = requireObjectId(req.params.groupId, "Group ID");
  const reminderId = requireObjectId(req.params.reminderId, "Reminder ID");
  const result = await generateGroupReminderNow(groupId, reminderId, actorId);
  respondGenerateNow(res, result);
});