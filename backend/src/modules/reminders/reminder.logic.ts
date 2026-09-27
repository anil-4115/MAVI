import type { IReminder } from "./reminder.types.js";

export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Floor a Date to a whole UTC minute; two "same slot" runs yield one trigger. */
export function utcMinuteKey(date: Date): string {
  return String(Math.floor(date.getTime() / MINUTE_MS));
}

/** "yyyy-mm-dd" UTC day key. */
export function dayKeyOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Day key of today in UTC. */
export function todayUtcDayKey(): string {
  return dayKeyOf(new Date());
}

/** Midnight UTC Date for a "yyyy-mm-dd" day key. */
export function dateFromDayKey(dayKey: string): Date {
  return new Date(`${dayKey}T00:00:00.000Z`);
}

export function addDaysUtc(date: Date | null, days: number): Date {
  return new Date((date ?? new Date()).getTime() + days * DAY_MS);
}

/**
 * One-time reminders fire once per scheduled slot: the key is the UTC-minute of
 * `nextTriggerAt`, so a duplicate scheduler run (or a manual Generate Now that
 * races the scheduler) can never double-deliver.
 */
export function oneTimeTriggerKey(nextTriggerAt: Date): string {
  return `once:${utcMinuteKey(nextTriggerAt)}`;
}

/** Generate-now uses a fixed key: one manual firing per reminder, ever. */
export const MANUAL_TRIGGER_KEY = "manual:1";

/** `recurring_pre` reminders fire at most once per occurrence of their rule. */
export function recurringPreTriggerKey(occurrenceDayKey: string): string {
  return `pre:${occurrenceDayKey}`;
}

/** Date the pre-reminder goes off for a given rule occurrence (`occurrence` at midnight UTC). */
export function preReminderTarget(occurrenceDayKey: string, offsetDays: number): Date {
  return new Date(dateFromDayKey(occurrenceDayKey).getTime() - offsetDays * DAY_MS);
}

export interface ReminderNotificationContent {
  title: string;
  message: string;
  groupName: string | null;
  link: string;
}

/**
 * Metadata payload for a delivered reminder notification plus its deep link.
 * All links are internally-constructed app paths (never user input).
 */
export function buildReminderNotificationContent(
  reminder: IReminder,
  groupName: string | null
): ReminderNotificationContent {
  const groupId = reminder.group ? reminder.group.toString() : null;
  switch (reminder.type) {
    case "personal":
      return { title: reminder.title, message: reminder.message, groupName: null, link: "/tools/reminders" };
    case "settlement":
      return {
        title: reminder.title,
        message: reminder.message,
        groupName,
        link: `/groups/${groupId}?tab=settlements`,
      };
    case "balance":
      return {
        title: reminder.title,
        message: reminder.message,
        groupName,
        link: `/groups/${groupId}?tab=balances`,
      };
    case "recurring_pre":
      return {
        title: reminder.title,
        message: reminder.message,
        groupName: groupId ? groupName : null,
        link: groupId ? `/groups/${groupId}?tab=expenses` : "/tools/recurring",
      };
  }
}