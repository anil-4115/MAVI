import { ApiError } from "../../utils/ApiError.js";
import {
  REMINDER_TYPES,
  isReminderType,
  type ReminderScope,
  type ReminderType,
} from "./reminder.types.js";

const TITLE_MAX = 120;
const MESSAGE_MAX = 400;
const OFFSET_DAYS_MAX = 60;

/** Now minus a small clock-skew tolerance for the "must be in the future" check. */
const FUTURE_TOLERANCE_MS = 60 * 1000;

const parseTitle = (value: unknown): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError(400, "Title must be between 1 and 120 characters");
  }
  const title = value.trim();
  if (title.length > TITLE_MAX) {
    throw new ApiError(400, "Title must be between 1 and 120 characters");
  }
  return title;
};

const parseMessage = (value: unknown): string => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") {
    throw new ApiError(400, "Message must be a string");
  }
  const message = value.trim();
  if (message.length > MESSAGE_MAX) {
    throw new ApiError(400, `Message must be at most ${MESSAGE_MAX} characters`);
  }
  return message;
};

const parseType = (value: unknown, scope: ReminderScope): ReminderType => {
  if (!isReminderType(value)) {
    throw new ApiError(400, `Type must be one of: ${REMINDER_TYPES.join(", ")}`);
  }
  const allowed: ReminderType[] = scope === "personal"
    ? ["personal", "recurring_pre"]
    : ["settlement", "balance", "recurring_pre"];
  if (!allowed.includes(value)) {
    throw new ApiError(
      400,
      `${scope === "personal" ? "Personal" : "Group"} reminders do not support type "${value}"`,
    );
  }
  return value;
};

const parseDueAt = (value: unknown, required: boolean): Date | null => {
  if (value === undefined || value === null) {
    if (required) throw new ApiError(400, "A trigger date and time is required");
    return null;
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "Trigger date must be a valid ISO 8601 date");
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, "Trigger date must be a valid ISO 8601 date");
  }
  if (date.getTime() <= Date.now() - FUTURE_TOLERANCE_MS) {
    throw new ApiError(400, "Trigger date and time must be in the future");
  }
  return date;
};

const parseOffsetDays = (value: unknown): number => {
  if (value === undefined || value === null) {
    throw new ApiError(400, "Offset days is required for recurring-head reminders");
  }
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > OFFSET_DAYS_MAX) {
    throw new ApiError(400, `Offset days must be an integer between 0 and ${OFFSET_DAYS_MAX}`);
  }
  return number;
};

const parseObjectIdRef = (value: unknown, label: string): string => {
  if (typeof value !== "string" || !isValidObjectId(value)) {
    throw new ApiError(400, `${label} must be a valid id`);
  }
  return value;
};

const isValidObjectId = (value: string): boolean => /^[a-fA-F0-9]{24}$/.test(value);

/* ---------------------------------- create -------------------------------- */

export interface CreateReminderInput {
  type: ReminderType;
  title: string;
  message: string;
  dueAt: Date | null;
  offsetDays: number | null;
  recurringRuleId: string | null;
  relatedSettlementId: string | null;
}

/**
 * Validate the create payload for a reminder in the given scope ("personal"
 * route vs "/groups/:groupId/reminders" route). Cross-field consistency between
 * the reminder type and its related fields is enforced here.
 */
export function validateCreateReminder(body: unknown, scope: ReminderScope): CreateReminderInput {
  const record = (body ?? {}) as Record<string, unknown>;
  const type = parseType(record.type, scope);

  if (scope === "personal" && record.groupId !== undefined && record.groupId !== null) {
    throw new ApiError(400, "Personal reminders cannot belong to a group");
  }

  let dueAt: Date | null = null;
  let offsetDays: number | null = null;
  let recurringRuleId: string | null = null;
  let relatedSettlementId: string | null = null;

  switch (type) {
    case "personal":
    case "settlement":
    case "balance":
      dueAt = parseDueAt(record.dueAt, true);
      break;
    case "recurring_pre":
      offsetDays = parseOffsetDays(record.offsetDays);
      recurringRuleId = parseObjectIdRef(record.recurringRuleId, "A recurring rule");
      if (record.dueAt !== undefined && record.dueAt !== null) {
        throw new ApiError(400, "Recurring-head reminders do not accept a trigger date");
      }
      break;
  }

  if (type === "settlement") {
    relatedSettlementId = parseObjectIdRef(record.relatedSettlementId, "A settlement");
  } else if (record.relatedSettlementId !== undefined && record.relatedSettlementId !== null) {
    throw new ApiError(400, "Only settlement reminders reference a settlement");
  }

  return {
    type,
    title: parseTitle(record.title),
    message: parseMessage(record.message),
    dueAt,
    offsetDays,
    recurringRuleId,
    relatedSettlementId,
  };
}

/* ---------------------------------- update -------------------------------- */

export interface UpdateReminderInput {
  title?: string;
  message?: string;
  /** One-time reminders only. */
  dueAt?: Date;
  /** recurring_pre reminders only. */
  offsetDays?: number;
}

export function validateUpdateReminder(body: unknown, type: ReminderType): UpdateReminderInput {
  const record = (body ?? {}) as Record<string, unknown>;

  if (record.type !== undefined || record.scope !== undefined) {
    throw new ApiError(400, "A reminder cannot change type or scope");
  }

  const input: UpdateReminderInput = {};
  if (record.title !== undefined && record.title !== null) input.title = parseTitle(record.title);
  if (record.message !== undefined && record.message !== null) input.message = parseMessage(record.message);

  if (record.dueAt !== undefined && record.dueAt !== null) {
    if (type === "recurring_pre") {
      throw new ApiError(400, "Recurring-head reminders do not accept a trigger date");
    }
    const date = parseDueAt(record.dueAt, true);
    input.dueAt = date as Date;
  }

  if (record.offsetDays !== undefined && record.offsetDays !== null) {
    if (type !== "recurring_pre") {
      throw new ApiError(400, "Only recurring-head reminders accept offset days");
    }
    input.offsetDays = parseOffsetDays(record.offsetDays);
  }

  if (Object.keys(input).length === 0) {
    throw new ApiError(400, "Provide at least one field to update");
  }

  return input;
}