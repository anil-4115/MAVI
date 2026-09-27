import { Icon } from "../../../components/ui/Icon";
import { formatMoney } from "../../../lib/money";
import {
  BUDGET_STATUS_LABELS,
  BUDGET_STATUS_TONES,
  type BudgetProgress,
} from "../api/budgetsApi";

interface BudgetRowProps {
  budget: BudgetProgress;
  currency: string;
  busy: boolean;
  /** True when the group is archived — everything is read-only then. */
  readOnly: boolean;
  onEdit: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
}

/**
 * One budget line. Status, percent used and remaining are rendered exactly as
 * the backend computed them; the bar only clamps the *width* for display.
 */
export function BudgetRow({
  budget,
  currency,
  busy,
  readOnly,
  onEdit,
  onToggleActive,
  onDelete,
}: BudgetRowProps) {
  const tone = BUDGET_STATUS_TONES[budget.status];
  const width = Math.max(0, Math.min(100, budget.percentUsed));
  const canAct = budget.canManage && !readOnly;

  return (
    <li className="budget-row">
      <div className="budget-row__head">
        <p className="row__primary">
          {budget.category}
          <span className={`badge badge--budget-${tone}`}>{BUDGET_STATUS_LABELS[budget.status]}</span>
          {!budget.active && <span className="badge badge--muted">Paused</span>}
        </p>
        <p className="budget-row__amounts">
          <span className={budget.remainingMinor < 0 ? "money money--negative" : "money"}>
            {formatMoney(budget.spentMinor, currency)}
          </span>
          <span className="budget-row__limit"> of {formatMoney(budget.amountMinor, currency)}</span>
        </p>
      </div>

      <div
        className={`budget-meter budget-meter--${tone}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(budget.percentUsed)}
        aria-label={`${budget.category} budget usage`}
      >
        <span className="budget-meter__fill" style={{ width: `${width}%` }} />
      </div>

      <p className="row__secondary">
        {budget.percentUsed}% used ·{" "}
        {budget.remainingMinor < 0
          ? `${formatMoney(Math.abs(budget.remainingMinor), currency)} over the limit`
          : `${formatMoney(budget.remainingMinor, currency)} left`}
        {budget.active ? "" : " · alerts are paused"}
      </p>

      {canAct && (
        <div className="budget-row__actions">
          <button className="btn btn--ghost btn--sm" type="button" disabled={busy} onClick={onToggleActive}>
            {budget.active ? "Pause" : "Resume"}
          </button>
          <button className="btn btn--ghost btn--sm" type="button" disabled={busy} onClick={onEdit}>
            <Icon name="edit" size={15} /> Edit
          </button>
          <button className="btn btn--danger btn--sm" type="button" disabled={busy} onClick={onDelete}>
            <Icon name="trash" size={15} /> Delete
          </button>
        </div>
      )}
    </li>
  );
}
