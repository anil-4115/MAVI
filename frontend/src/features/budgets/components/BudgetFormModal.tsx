import { Modal } from "../../../components/ui/Modal";
import { Banner } from "../../../components/ui/Banner";
import { getErrorMessage } from "../../../services/api";
import { minorToRupeesText, parseRupeesToMinor } from "../../expenses/lib/input";
import {
  BUDGET_CATEGORIES,
  type BudgetCategory,
  type CreateBudgetPayload,
  type PublicBudget,
  type UpdateBudgetPayload,
} from "../api/budgetsApi";
import { isMonthKey } from "../lib/month";
import { useState, type FormEvent } from "react";

interface BudgetFormModalProps {
  open: boolean;
  /** Month the planner is currently showing (pre-selected on create). */
  month: string;
  /** "Personal" or the group's name — shown in the dialog description. */
  scopeLabel: string;
  initial?: PublicBudget | null;
  onCreate: (payload: CreateBudgetPayload) => Promise<void>;
  onUpdate: (budgetId: string, payload: UpdateBudgetPayload) => Promise<void>;
  /** Dismissed without saving (Cancel, Escape, backdrop click). */
  onClose: () => void;
  /** A create/update request succeeded. */
  onSaved: () => void;
}

const DEFAULT_CATEGORY: BudgetCategory = "Food & Drinks";

/**
 * Create/edit dialog for a single monthly budget. The amount is typed in rupees
 * and converted to integer minor units with the shared input helper — the
 * backend re-validates everything, so this only fails fast on obvious mistakes.
 */
export function BudgetFormModal({
  open,
  month,
  scopeLabel,
  initial,
  onCreate,
  onUpdate,
  onClose,
  onSaved,
}: BudgetFormModalProps) {
  const isEditing = Boolean(initial);
  const [category, setCategory] = useState<BudgetCategory>(initial?.category ?? DEFAULT_CATEGORY);
  const [amountText, setAmountText] = useState(initial ? minorToRupeesText(initial.amountMinor) : "");
  const [formMonth, setFormMonth] = useState(initial?.month ?? month);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const close = () => {
    setFieldError(null);
    setSubmitError(null);
    onClose();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitError(null);

    const amountMinor = parseRupeesToMinor(amountText);
    if (amountMinor === null || amountMinor < 1) {
      setFieldError("Enter an amount greater than zero, e.g. 5000 or 5000.50.");
      return;
    }
    if (!isMonthKey(formMonth)) {
      setFieldError("Pick a valid month.");
      return;
    }
    setFieldError(null);
    setIsSaving(true);
    try {
      if (initial) {
        await onUpdate(initial.id, { month: formMonth, category, amountMinor });
      } else {
        await onCreate({ month: formMonth, category, amountMinor });
      }
      onSaved();
    } catch (submitFailure) {
      setSubmitError(getErrorMessage(submitFailure));
      setIsSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={isEditing ? `Edit ${initial?.category} budget` : "New budget"}
      description={`${scopeLabel} · one limit per category per month.`}
      onClose={close}
      footer={
        <>
          <button className="btn btn--secondary" type="button" onClick={close} disabled={isSaving}>
            Cancel
          </button>
          <button className="btn" type="submit" form="budget-form" disabled={isSaving}>
            {isSaving ? "Saving…" : isEditing ? "Save changes" : "Create budget"}
          </button>
        </>
      }
    >
      <form id="budget-form" className="form budget-form" onSubmit={handleSubmit} noValidate>
        {submitError && <Banner tone="error">{submitError}</Banner>}

        <div className="field">
          <label htmlFor="budget-category">Category</label>
          <select
            id="budget-category"
            value={category}
            onChange={(event) => setCategory(event.target.value as BudgetCategory)}
          >
            {BUDGET_CATEGORIES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </div>

        <div className="budget-form__row">
          <div className={`field${fieldError ? " field--invalid" : ""}`}>
            <label htmlFor="budget-amount">Monthly limit (₹)</label>
            <input
              id="budget-amount"
              type="text"
              inputMode="decimal"
              value={amountText}
              onChange={(event) => setAmountText(event.target.value)}
              placeholder="5000"
            />
          </div>
          <div className="field">
            <label htmlFor="budget-month">Month</label>
            <input
              id="budget-month"
              type="month"
              value={formMonth}
              onChange={(event) => setFormMonth(event.target.value)}
            />
          </div>
        </div>

        {fieldError && <p className="field__error">{fieldError}</p>}

        <p className="form-hint">
          Spending is read from your recorded expenses — the backend classifies each one and flags the
          limit at 75%, 90% and above 100%.
        </p>
      </form>
    </Modal>
  );
}
