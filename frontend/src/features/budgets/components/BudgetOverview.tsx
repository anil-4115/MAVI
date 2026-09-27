import { Icon } from "../../../components/ui/Icon";
import { formatMoney } from "../../../lib/money";
import type { BudgetSummary } from "../api/budgetsApi";
import { formatMonthLabel } from "../lib/month";

interface BudgetOverviewProps {
  summary: BudgetSummary;
  currency: string;
}

/**
 * Top cards (budgeted / spent / remaining / usage) plus the two derived views
 * the backend sends alongside them: how the month was allocated across
 * budgeted categories, and where money actually went (budgeted AND unbudgeted
 * categories). Percentages and totals are formatted, never recalculated.
 */
export function BudgetOverview({ summary, currency }: BudgetOverviewProps) {
  const { overview, allocation, breakdown } = summary;
  const overBudget = overview.remainingMinor < 0;

  return (
    <>
      <section className="card">
        <div className="card__header">
          <h2 className="card__title">
            <span className="card__title-icon" aria-hidden="true">
              <Icon name="wallet" size={16} />
            </span>
            {formatMonthLabel(summary.month)}
          </h2>
          <p className="card__title-hint">
            {overview.budgetCount === 0
              ? "No budgets set for this month"
              : `${overview.budgetCount} budget${overview.budgetCount === 1 ? "" : "s"} tracked`}
          </p>
        </div>

        <div className="summary-grid">
          <div className="summary-card">
            <p className="summary-card__label">Budgeted</p>
            <p className="summary-card__value">{formatMoney(overview.totalBudgetMinor, currency)}</p>
          </div>
          <div className="summary-card">
            <p className="summary-card__label">Spent</p>
            <p className="summary-card__value">{formatMoney(overview.totalSpentMinor, currency)}</p>
          </div>
          <div className="summary-card">
            <p className="summary-card__label">{overBudget ? "Over by" : "Remaining"}</p>
            <p className={`summary-card__value ${overBudget ? "money--negative" : ""}`}>
              {formatMoney(Math.abs(overview.remainingMinor), currency)}
            </p>
          </div>
          <div className="summary-card">
            <p className="summary-card__label">Used</p>
            <p className="summary-card__value">
              {overview.usagePercent === null ? "—" : `${overview.usagePercent}%`}
            </p>
            <p className="summary-card__hint">
              {overview.usagePercent === null ? "Nothing budgeted yet" : "of the budgeted total"}
            </p>
          </div>
        </div>
      </section>

      <div className="budget-columns">
        <section className="card">
          <div className="card__header">
            <h3 className="card__title">Allocation</h3>
            <p className="card__title-hint">Share of the budgeted total</p>
          </div>
          {allocation.length === 0 ? (
            <p className="budget-empty-note">Set a budget to see how this month is split.</p>
          ) : (
            <ul className="rows budget-allocation">
              {allocation.map((entry) => (
                <li key={entry.category} className="row">
                  <div className="budget-allocation__bar" aria-hidden="true">
                    <span className="budget-meter__fill" style={{ width: `${entry.percentAllocated}%` }} />
                  </div>
                  <p className="row__primary">
                    {entry.category}
                    <span className="row__secondary">{entry.percentAllocated}%</span>
                  </p>
                  <p className="money budget-allocation__amount">
                    {formatMoney(entry.amountMinor, currency)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card__header">
            <h3 className="card__title">Where it went</h3>
            <p className="card__title-hint">All classified spending this month</p>
          </div>
          {breakdown.length === 0 ? (
            <p className="budget-empty-note">No spending recorded for this month yet.</p>
          ) : (
            <ul className="rows budget-breakdown">
              {breakdown.map((entry) => (
                <li key={entry.category} className="row">
                  <p className="row__primary">{entry.category}</p>
                  <p className="money budget-breakdown__amount">
                    {formatMoney(entry.spentMinor, currency)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
