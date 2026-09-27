/**
 * Offline self-tests for the reminders engine (no DB, no HTTP).
 *
 * Covers:
 *   - Reminder type/scope catalogues, labels and type guards.
 *   - The reserved sentinel group id used to persist personal notifications.
 *   - UTC day-key/minuted-key math and the recurrence-reminder window.
 *   - Trigger-key idempotency: one-shot slots, manual keys, per-occurrence keys.
 *   - Deep-link/metadata building for every reminder type.
 *
 *   npx tsx scripts/reminders-selftest.ts
 */
import { Types } from "mongoose";
import {
  DAY_MS,
  MANUAL_TRIGGER_KEY,
  MINUTE_MS,
  buildReminderNotificationContent,
  dayKeyOf,
  dateFromDayKey,
  oneTimeTriggerKey,
  preReminderTarget,
  recurringPreTriggerKey,
  utcMinuteKey,
} from "../src/modules/reminders/reminder.logic.js";
import {
  PERSONAL_NOTIFICATION_GROUP,
  REMINDER_SCOPES,
  REMINDER_TYPES,
  REMINDER_TYPE_LABELS,
  isReminderScope,
  isReminderType,
  type IReminder,
} from "../src/modules/reminders/reminder.types.js";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/notification.types.js";

let failures = 0;
const failuresList: string[] = [];
const passCount = { n: 0 };

const check = (condition: boolean, label: string): void => {
  if (condition) {
    passCount.n++;
  } else {
    failures++;
    failuresList.push(`FAIL: ${label}`);
  }
};

const eq = (actual: unknown, expected: unknown, label: string): void => {
  check(actual === expected, `${label} (expected ${String(expected)}, got ${String(actual)})`);
};

/* --------------------------- 1. type catalogue ---------------------------- */
{
  const expectedTypes = ["personal", "settlement", "balance", "recurring_pre"];
  eq(REMINDER_TYPES.length, expectedTypes.length, "types: exactly 4 reminder types");
  for (const t of expectedTypes) {
    check((REMINDER_TYPES as readonly string[]).includes(t), `types: includes ${t}`);
  }
  check(isReminderType("personal") && isReminderType("recurring_pre"), "types: guards accept valid types");
  check(!isReminderType("expense") && !isReminderType(null) && !isReminderType(42), "types: guards reject invalid values");
  check(REMINDER_SCOPES.length === 2 && isReminderScope("personal") && isReminderScope("group"), "types: scopes are personal|group");
  eq(REMINDER_TYPE_LABELS.personal, "Personal", "labels: personal");
  eq(REMINDER_TYPE_LABELS.settlement, "Settlement", "labels: settlement");
  eq(REMINDER_TYPE_LABELS.balance, "Balance", "labels: balance");
  eq(REMINDER_TYPE_LABELS.recurring_pre, "Recurring", "labels: recurring_pre");
}

/* ------------------------- 2. sentinel notification group ------------------ */
{
  eq(PERSONAL_NOTIFICATION_GROUP.length, 24, "sentinel: is a 24-char hex ObjectId");
  check(/^[a-fA-F0-9]{24}$/.test(PERSONAL_NOTIFICATION_GROUP), "sentinel: hex-only");
  check(PERSONAL_NOTIFICATION_GROUP !== "000000000000000000000000", "sentinel: not the all-zero id");
  const parsed = new Types.ObjectId(PERSONAL_NOTIFICATION_GROUP);
  eq(parsed.toString(), PERSONAL_NOTIFICATION_GROUP, "sentinel: parses to itself");
  check((NOTIFICATION_TYPES as readonly string[]).includes("reminder"), "notifications: 'reminder' type registered");
}

/* ---------------------------- 3. UTC date math ---------------------------- */
{
  eq(dayKeyOf(new Date("2026-03-05T23:59:59.999Z")), "2026-03-05", "dayKey: last millisecond of a day");
  eq(dayKeyOf(new Date("2026-03-06T00:00:00.000Z")), "2026-03-06", "dayKey: first millisecond boundary");
  eq(dayKeyOf(new Date("2024-12-31T18:30:00.000Z")), "2024-12-31", "dayKey: year boundary stays UTC");
  eq(dateFromDayKey("2026-03-10").toISOString(), "2026-03-10T00:00:00.000Z", "dayKey->date at UTC midnight");
  eq(
    preReminderTarget("2026-03-10", 2).toISOString(),
    "2026-03-08T00:00:00.000Z",
    "preTarget: occurrence minus 2 days",
  );
  eq(
    preReminderTarget("2026-03-10", 0).toISOString(),
    "2026-03-10T00:00:00.000Z",
    "preTarget: offset 0 stays on the occurrence day",
  );
  eq(DAY_MS, 24 * 60 * 60 * 1000, "units: DAY_MS constant");
  eq(MINUTE_MS, 60 * 1000, "units: MINUTE_MS constant");
}

/* -------------------------- 4. UTC minute keys ---------------------------- */
{
  const t = new Date("2026-03-10T08:15:20.000Z");
  eq(utcMinuteKey(t), String(Math.floor(t.getTime() / MINUTE_MS)), "minuteKey: floors to whole UTC minutes");
  const sameMinute = new Date("2026-03-10T08:15:50.000Z");
  eq(utcMinuteKey(t), utcMinuteKey(sameMinute), "minuteKey: two ticks in the same minute share a key");
  const nextMinute = new Date("2026-03-10T08:16:00.000Z");
  check(utcMinuteKey(t) !== utcMinuteKey(nextMinute), "minuteKey: next minute differs");
}

/* --------------------------- 5. trigger keys ------------------------------ */
{
  const slot = new Date("2026-03-10T08:15:00.000Z");
  eq(oneTimeTriggerKey(slot), `once:${utcMinuteKey(slot)}`, "oneTime: key is the once-prefixed minute slot");
  eq(
    oneTimeTriggerKey(new Date("2026-03-10T08:15:20.000Z")),
    oneTimeTriggerKey(slot),
    "oneTime: same minute slot -> same key (dedupe window)",
  );
  check(oneTimeTriggerKey(slot) !== oneTimeTriggerKey(new Date("2026-03-11T08:15:00.000Z")), "oneTime: different day differs");
  eq(MANUAL_TRIGGER_KEY, "manual:1", "manual: generate-now key is fixed");
  check(MANUAL_TRIGGER_KEY !== oneTimeTriggerKey(slot), "manual: never collides with a scheduled slot");
  eq(recurringPreTriggerKey("2026-03-10"), "pre:2026-03-10", "pre: per-occurrence key");
  check(recurringPreTriggerKey("2026-03-10") !== recurringPreTriggerKey("2026-03-17"), "pre: next occurrence differs");
}

/* ------------------------- 6. content/deep-link builder -------------------- */
{
  const fake = (type: IReminder["type"], group: string | null): IReminder =>
    ({ type, group, title: "Sample", message: "Note" }) as unknown as IReminder;

  const personal = buildReminderNotificationContent(fake("personal", null), null);
  eq(personal.link, "/tools/reminders", "content: personal deep-link to /tools/reminders");
  eq(personal.groupName, null, "content: personal has no group label");
  eq(personal.title, "Sample", "content: title forwarded");
  eq(personal.message, "Note", "content: message forwarded");

  const settlement = buildReminderNotificationContent(fake("settlement", "g1"), "Flatmates");
  eq(settlement.link, "/groups/g1?tab=settlements", "content: settlement deep-link to settlements tab");
  eq(settlement.groupName, "Flatmates", "content: settlement carries group label");

  const balance = buildReminderNotificationContent(fake("balance", "g1"), "Flatmates");
  eq(balance.link, "/groups/g1?tab=balances", "content: balance deep-link to balances tab");

  const preGroup = buildReminderNotificationContent(fake("recurring_pre", "g1"), "Flatmates");
  eq(preGroup.link, "/groups/g1?tab=expenses", "content: group recurring-head deep-link to expenses tab");

  const prePersonal = buildReminderNotificationContent(fake("recurring_pre", null), null);
  eq(prePersonal.link, "/tools/recurring", "content: personal recurring-head deep-link to /tools/recurring");
  eq(prePersonal.groupName, null, "content: personal recurring-head has no group label");
}

console.log("PASS=" + passCount.n + " FAIL=" + failures);
if (failures > 0) {
  failuresList.forEach((f) => console.log(f));
  process.exit(1);
}