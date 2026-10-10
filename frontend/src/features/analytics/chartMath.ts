import type { CategorySpend, SpendingCategory } from "./api/analyticsApi";

/**
 * Pure chart math shared by the analytics bar/donut charts and the month
 * selector. Kept free of React and app imports so the calculations can be
 * unit-tested directly (`node --test`).
 */

/** Number of months offered by the analytics selector (= backend window). */
export const MONTH_OPTION_COUNT = 6;

/** Donut ring geometry (viewBox units). */
export const DONUT_RADIUS = 72;
export const DONUT_VIEW = 180;
export const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

/** Gap between donut segments and the minimum visible arc length (viewBox units). */
const DONUT_SEGMENT_GAP = 3;
const DONUT_MIN_DASH = 0.4;

/** Shift a YYYY-MM month key by a number of months (UTC, month-count safe). */
export function shiftMonthKey(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, (month ?? 1) - 1 + offset, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Trailing month options ending at `referenceKey`, oldest first. */
export function buildMonthOptions(referenceKey: string, count = MONTH_OPTION_COUNT): string[] {
  return Array.from({ length: count }, (_, index) => shiftMonthKey(referenceKey, index - (count - 1)));
}

/**
 * Compact axis label for a value expressed in minor units (paise). Converts to
 * major units exactly once and respects the supplied currency, e.g.
 * `₹250`, `₹1.2k`, `USD 1.2k`.
 */
export function compactMoneyMinor(valueMinor: number, currency = "INR"): string {
  const symbol = currency === "INR" ? "₹" : `${currency} `;
  const major = valueMinor / 100;
  if (major < 1000) {
    return `${symbol}${Math.round(major)}`;
  }
  const thousands = Math.round(major / 100) / 10;
  return `${symbol}${thousands}k`;
}

/**
 * Gridline values for a bar-chart max expressed in minor units. The values are
 * returned in the same (minor) unit as the input, preserving gridline
 * positions; only the labels are converted via `compactMoneyMinor`.
 */
export function buildAxisGrid(maxMinor: number): number[] {
  return [3, 2, 1].map((div) => Math.round((maxMinor / 4) * div));
}

export interface DonutSegment {
  category: SpendingCategory;
  amountMinor: number;
  dash: number;
  rest: number;
  offset: number;
  cumulative: number;
}

/**
 * Dash/offset geometry for each donut segment. `dash + rest` always equals the
 * circumference (so the visible arc cannot overflow), including for very small
 * slices, while leaving a consistent gap between segments.
 */
export function buildDonutSegments(
  visible: CategorySpend[],
  totalMinor: number,
  circumference = DONUT_CIRCUMFERENCE,
): DonutSegment[] {
  const total = Math.max(totalMinor, 1);
  return visible.reduce<DonutSegment[]>((acc, entry) => {
    const fraction = entry.amountMinor / total;
    const rawDash = fraction * circumference;
    const previous = acc[acc.length - 1];
    const startFraction = previous ? previous.cumulative : 0;
    const dash = Math.max(rawDash - DONUT_SEGMENT_GAP, DONUT_MIN_DASH);
    acc.push({
      category: entry.category,
      amountMinor: entry.amountMinor,
      dash,
      rest: circumference - dash,
      offset: startFraction === 0 ? 0 : -startFraction * circumference,
      cumulative: startFraction + fraction,
    });
    return acc;
  }, []);
}
