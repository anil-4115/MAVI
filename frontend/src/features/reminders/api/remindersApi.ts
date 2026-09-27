import type { ApiEnvelope } from "../../../lib/types";
import api from "../../../services/api";

/**
 * Reminder API contract (backend/src/modules/reminders/*).
 *
 * Reminders are `personal` (no group) or `group` scoped. Group-scoped kinds are
 * `settlement`, `balance` and `recurring_pre`; personal-scoped kinds are
 * `personal` and `recurring_pre`. Only `recurring_pre` repeats — the others are
 * one-time definitions that deactivate once triggered. All timestamps are
 * ISO 8601; the backend remains authoritative for relevance and idempotency.
 */

export const REMINDER_TYPES = ["personal", "settlement", "balance", "recurring_pre"] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

export const REMINDER_SCOPES = ["personal", "group"] as const;
export type ReminderScope = (typeof REMINDER_SCOPES)[number];

export const REMINDER_TYPE_LABELS: Record<ReminderType, string> = {
  personal: "Personal",
  settlement: "Settlement",
  balance: "Balance",
  recurring_pre: "Recurring",
};

/** The types exposed by each scope. */
export const REMINDER_TYPES_BY_SCOPE: Record<ReminderScope, ReminderType[]> = {
  personal: ["personal", "recurring_pre"],
  group: ["settlement", "balance", "recurring_pre"],
};

/** Mirrors backend PublicReminder. */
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

export interface CreatePersonalReminderPayload {
  type: "personal" | "recurring_pre";
  title: string;
  message?: string;
  dueAt?: string | null;
  offsetDays?: number | null;
  recurringRuleId?: string | null;
}

export interface CreateGroupReminderPayload {
  type: "settlement" | "balance" | "recurring_pre";
  title: string;
  message?: string;
  dueAt?: string | null;
  offsetDays?: number | null;
  recurringRuleId?: string | null;
  relatedSettlementId?: string | null;
}

export interface UpdateReminderPayload {
  title?: string;
  message?: string;
  /** One-time reminders only. */
  dueAt?: string | null;
  /** recurring_pre reminders only. */
  offsetDays?: number | null;
}

export interface GenerateReminderNowResult {
  delivered: boolean;
  skipped: boolean;
  deactivated: boolean;
}

type ReminderResponse = ApiEnvelope<{ reminder: PublicReminder }>;
type ReminderListResponse = ApiEnvelope<{ reminders: PublicReminder[] }>;
type GenerateResponse = ApiEnvelope<{ result: GenerateReminderNowResult }>;

/* ------------------------------ personal reminders ------------------------- */

export const listPersonalReminders = async (): Promise<PublicReminder[]> => {
  const response = await api.get<ReminderListResponse>("/reminders/personal");
  return response.data.data.reminders;
};

export const createPersonalReminder = async (
  payload: CreatePersonalReminderPayload,
): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>("/reminders/personal", payload);
  return response.data.data.reminder;
};

export const updatePersonalReminder = async (
  reminderId: string,
  payload: UpdateReminderPayload,
): Promise<PublicReminder> => {
  const response = await api.patch<ReminderResponse>(`/reminders/personal/${reminderId}`, payload);
  return response.data.data.reminder;
};

export const deletePersonalReminder = async (reminderId: string): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(`/reminders/personal/${reminderId}`);
};

export const pausePersonalReminder = async (reminderId: string): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>(`/reminders/personal/${reminderId}/pause`);
  return response.data.data.reminder;
};

export const resumePersonalReminder = async (reminderId: string): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>(`/reminders/personal/${reminderId}/resume`);
  return response.data.data.reminder;
};

export const generatePersonalReminderNow = async (
  reminderId: string,
): Promise<GenerateReminderNowResult> => {
  const response = await api.post<GenerateResponse>(`/reminders/personal/${reminderId}/generate-now`);
  return response.data.data.result;
};

/* -------------------------------- group reminders --------------------------- */

export const listGroupReminders = async (groupId: string): Promise<PublicReminder[]> => {
  const response = await api.get<ReminderListResponse>(`/groups/${groupId}/reminders`);
  return response.data.data.reminders;
};

export const createGroupReminder = async (
  groupId: string,
  payload: CreateGroupReminderPayload,
): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>(`/groups/${groupId}/reminders`, payload);
  return response.data.data.reminder;
};

export const updateGroupReminder = async (
  groupId: string,
  reminderId: string,
  payload: UpdateReminderPayload,
): Promise<PublicReminder> => {
  const response = await api.patch<ReminderResponse>(
    `/groups/${groupId}/reminders/${reminderId}`,
    payload,
  );
  return response.data.data.reminder;
};

export const deleteGroupReminder = async (groupId: string, reminderId: string): Promise<void> => {
  await api.delete<ApiEnvelope<null>>(`/groups/${groupId}/reminders/${reminderId}`);
};

export const pauseGroupReminder = async (
  groupId: string,
  reminderId: string,
): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>(`/groups/${groupId}/reminders/${reminderId}/pause`);
  return response.data.data.reminder;
};

export const resumeGroupReminder = async (
  groupId: string,
  reminderId: string,
): Promise<PublicReminder> => {
  const response = await api.post<ReminderResponse>(`/groups/${groupId}/reminders/${reminderId}/resume`);
  return response.data.data.reminder;
};

export const generateGroupReminderNow = async (
  groupId: string,
  reminderId: string,
): Promise<GenerateReminderNowResult> => {
  const response = await api.post<GenerateResponse>(
    `/groups/${groupId}/reminders/${reminderId}/generate-now`,
  );
  return response.data.data.result;
};