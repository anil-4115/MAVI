import type { ApiEnvelope } from "../../../lib/types";
import api from "../../../services/api";

export const SPENDING_CATEGORIES = [
  "Food & Drinks",
  "Travel",
  "Shopping",
  "Bills",
  "Entertainment",
  "Others",
] as const;

export type SpendingCategory = (typeof SPENDING_CATEGORIES)[number];

export interface CategorySpend {
  category: SpendingCategory;
  amountMinor: number;
}

export interface MonthSpend {
  month: string;
  totalMinor: number;
}

export interface TopSpender {
  userId: string;
  name: string;
  amountMinor: number;
  rank: number;
}

export interface SpendingAnalytics {
  month: string;
  currency: string;
  totalSpentMinor: number;
  categories: CategorySpend[];
  byMonth: MonthSpend[];
  topSpenders: TopSpender[];
}

type AnalyticsResponse = ApiEnvelope<SpendingAnalytics>;

/** Read-only monthly spending analytics (backend aggregates; frontend never computes money). */
export const getSpendingAnalytics = async (month?: string): Promise<SpendingAnalytics> => {
  const response = await api.get<AnalyticsResponse>("/analytics/spending", {
    params: month ? { month } : undefined,
  });
  return response.data.data;
};

/**
 * Category chart colors resolve to theme tokens (defined per theme in
 * index.css) so arcs and swatches stay legible on Light, Dark and Blue surfaces.
 */
export const CATEGORY_COLOR_VARS: Record<SpendingCategory, string> = {
  "Food & Drinks": "var(--cat-food)",
  Travel: "var(--cat-travel)",
  Shopping: "var(--cat-shopping)",
  Bills: "var(--cat-bills)",
  Entertainment: "var(--cat-entertainment)",
  Others: "var(--cat-others)",
};

export const MONTH_LABELS: string[] = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  const label = MONTH_LABELS[(month ?? 1) - 1] ?? String(month);
  return `${label} ${year}`;
}

export function shortMonthLabel(monthKey: string): string {
  const [, month] = monthKey.split("-").map(Number);
  return (MONTH_LABELS[(month ?? 1) - 1] ?? String(month)).slice(0, 3);
}

export function currentMonthKey(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export { shiftMonthKey as shiftMonth } from "../chartMath";