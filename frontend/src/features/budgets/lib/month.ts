/**
 * Month-key helpers for the Budget Planner.
 *
 * Budgets are stored per UTC "YYYY-MM" key. The browser's local month is used
 * as the default view because that is what a person means by "this month"; the
 * backend buckets spend in UTC and simply echoes the requested key back, so
 * near month boundaries the two can differ by a few hours at most. No date maths
 * beyond integer key shifting happens here.
 */

const MONTH_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_LABEL = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });

export const isMonthKey = (value: string): boolean => MONTH_KEY_PATTERN.test(value);

/** The current local month as "YYYY-MM". */
export function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** Shift a month key by `delta` months (negative = earlier). */
export function shiftMonthKey(monthKey: string, delta: number): string {
  const [yearPart, monthPart] = monthKey.split("-");
  const shifted = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "September 2026" for a "YYYY-MM" key. */
export function formatMonthLabel(monthKey: string): string {
  const [yearPart, monthPart] = monthKey.split("-");
  const date = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1, 1));
  if (Number.isNaN(date.getTime())) {
    return monthKey;
  }
  return MONTH_LABEL.format(date);
}
