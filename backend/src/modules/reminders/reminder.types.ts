import type { Types } from "mongoose";

/**
 * Reminder types (P5). The first four are the supported reminder kinds:
 *
 * - `personal`       one-time, no group context (e.g. "pay my electricity bill").
 * - `settlement`     one-time, linked to a specific settlement in a group.
 * - `balance`        one-time, linked to a group; at trigger time it snapshots
 *                    the current balance and fires only when the user still has
 *                    an outstanding position.
 * - `recurring_pre`  recurring-headed: linked to a recurring rule, fires
 *                    `offsetDays` before the rule's next occurrence.
 *
 * Only `recurring_pre` is repeating; the others are one-time definitions that
 * deactivate after they are triggered (generated "now" runs included).
 */
export const REMINDER_TYPES = ["personal", "settlement", "balance", "recurring_pre"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

/** `personal` = no group context; `group` = tied to a specific group. */
export const REMINDER_SCOPES = ["personal", "group"] as const;
export type ReminderScope = (typeof REMINDER_SCOPES)[number];

export const isReminderType = (value: unknown): value is ReminderType =>
  typeof value === "string" && (REMINDER_TYPES as readonly string[]).includes(value);

export const isReminderScope = (value: unknown): value is ReminderScope =>
  typeof value === "string" && (REMINDER_SCOPES as readonly string[]).includes(value);

/** Human labels used inside reminder notification metadata. */
export const REMINDER_TYPE_LABELS: Record<ReminderType, string> = {
  personal: "Personal",
  settlement: "Settlement",
  balance: "Balance",
  recurring_pre: "Recurring",
};

/**
 * Personal reminders have no real group, but the Notification schema requires a
 * non-null `group` for every row and the schema is intentionally frozen (P5
 * decision). A single well-formed ObjectId that matches no real group is used
 * as the sentinel `group` value for personal-reminder notifications (approved
 * design):
 *
 * - The notifications UI routes the `reminder` type via `metadata.link`, so the
 *   sentinel is never surfaced to the user.
 * - A real group's ActivityTab filters by its own group id, so sentinel rows
 *   never leak into a group timeline.
 */
export const PERSONAL_NOTIFICATION_GROUP = "000000000000000000000001";

/** Persisted reminder definition. */
export interface IReminder {
  owner: Types.ObjectId;
  scope: ReminderScope;
  type: ReminderType;
  group: Types.ObjectId | null;
  recurringRule: Types.ObjectId | null;
  relatedSettlement: Types.ObjectId | null;
  title: string;
  message: string;
  dueAt: Date | null;
  offsetDays: number | null;
  nextTriggerAt: Date | null;
  active: boolean;
  lastTriggeredAt: Date | null;
  triggeredCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Idempotency ledger for a fired reminder trigger. */
export interface IReminderTrigger {
  reminder: Types.ObjectId;
  triggerKey: string;
  createdAt: Date;
}

/** Safe, serialized reminder. Never includes sensitive user fields. */
export interface PublicReminder {
  id: string;
  owner: string;
  scope: ReminderScope;
  type: ReminderType;
  group: string | null;
  recurringRuleId: string | null;
  relatedSettlementId: string | null;
  title: string;
  message: string;
  dueAt: string | null;
  offsetDays: number | null;
  nextTriggerAt: string | null;
  active: boolean;
  lastTriggeredAt: string | null;
  triggeredCount: number;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Result of a "generate now" run. */
export interface GenerateNowResult {
  delivered: boolean;
  skipped: boolean;
  deactivated: boolean;
}