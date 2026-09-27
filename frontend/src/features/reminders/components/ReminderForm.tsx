import { useEffect, useState, type FormEvent } from "react";
import { Banner } from "../../../components/ui/Banner";
import { formatMoney } from "../../../lib/money";
import { getErrorMessage } from "../../../services/api";
import { RECURRING_FREQUENCY_LABELS, type PublicRecurringRule } from "../../recurring/api/recurringApi";
import { listSettlements, type PublicSettlement } from "../../settlements/api/settlementsApi";
import {
  REMINDER_TYPES_BY_SCOPE,
  type CreateGroupReminderPayload,
  type CreatePersonalReminderPayload,
  type PublicReminder,
  type ReminderType,
  type UpdateReminderPayload,
} from "../api/remindersApi";
import type { ReminderScope } from "../hooks/useReminders";

interface FieldErrors {
  title?: string | null;
  message?: string | null;
  due?: string | null;
  offset?: string | null;
  rule?: string | null;
  settlement?: string | null;
}

interface ReminderFormProps {
  scope: ReminderScope;
  memberName: (userId: string) => string;
  rules: PublicRecurringRule[];
  initial?: PublicReminder | null;
  onCreate: (payload: CreatePersonalReminderPayload | CreateGroupReminderPayload) => Promise<PublicReminder>;
  onUpdate: (reminderId: string, payload: UpdateReminderPayload) => Promise<PublicReminder>;
  onCompleted: () => void;
  onCancel: () => void;
}

const FUTURE_TOLERANCE_MS = 60 * 1000;
const uppercaseFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

function toLocalDatetimeValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Render a UTC day key (`YYYY-MM-DD`) without a local-timezone day shift. */
function formatDayKey(dayKey: string): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  if (!year || !month || !day) {
    return dayKey;
  }
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

export function ReminderForm({
  scope,
  memberName,
  rules,
  initial,
  onCreate,
  onUpdate,
  onCompleted,
  onCancel,
}: ReminderFormProps) {
  const isGroup = scope.type === "group";
  const isEditing = Boolean(initial);
  const types = REMINDER_TYPES_BY_SCOPE[scope.type];
  const isPre = initial?.type === "recurring_pre";

  const [kind, setKind] = useState<ReminderType>(initial?.type ?? types[0]);
  const [title, setTitle] = useState(initial?.title ?? "");
  const [message, setMessage] = useState(initial?.message ?? "");
  const [dueAtText, setDueAtText] = useState(initial?.dueAt ? toLocalDatetimeValue(initial.dueAt) : "");
  const [offsetDaysText, setOffsetDaysText] = useState(
    initial?.offsetDays !== null && initial?.offsetDays !== undefined ? String(initial.offsetDays) : "1",
  );
  const [recurringRuleId, setRecurringRuleId] = useState(initial?.recurringRuleId ?? "");
  const [relatedSettlementId, setRelatedSettlementId] = useState(initial?.relatedSettlementId ?? "");

  const [settlements, setSettlements] = useState<PublicSettlement[] | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const needsSettlements = isGroup && kind === "settlement" && !isPre;

  useEffect(() => {
    if (!needsSettlements) {
      setSettlements(null);
      return undefined;
    }
    let cancelled = false;
    setSettlements(null);
    listSettlements(scope.groupId, { page: 1, limit: 100, status: "completed" })
      .then((result) => {
        if (!cancelled) {
          setSettlements(result.items);
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setSubmitError(getErrorMessage(loadError));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [needsSettlements, scope]);

  const allowedDefaultTypes = types.filter((option) => option !== "recurring_pre" || rules.length > 0);

  const validate = (): boolean => {
    const errors: FieldErrors = {};
    const trimmedTitle = title.trim();

    if (trimmedTitle.length < 1 || trimmedTitle.length > 120) {
      errors.title = "Title must be between 1 and 120 characters.";
    }
    if (message.length > 400) {
      errors.message = "Message must be at most 400 characters.";
    }

    if (kind === "recurring_pre") {
      const offset = Number(offsetDaysText);
      if (!/^\d+$/.test(offsetDaysText.trim()) || !Number.isInteger(offset) || offset < 0 || offset > 60) {
        errors.offset = "Offset days must be an integer between 0 and 60.";
      }
      if (!recurringRuleId || !rules.some((rule) => rule.id === recurringRuleId)) {
        errors.rule = "Select a recurring rule to link.";
      }
    } else {
      if (dueAtText.trim() === "") {
        errors.due = "Pick a trigger date and time.";
      } else {
        const due = new Date(dueAtText).getTime();
        if (Number.isNaN(due) || due <= Date.now() - FUTURE_TOLERANCE_MS) {
          errors.due = "Trigger date and time must be in the future.";
        }
      }
      if (kind === "settlement" && !relatedSettlementId) {
        errors.settlement = "Select the settlement to remind about.";
      }
    }

    setFieldErrors(errors);
    return Object.values(errors).every((value) => !value);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitError(null);
    if (!validate()) {
      return;
    }
    setIsSaving(true);
    try {
      const common = { title: title.trim(), message: message.trim() };
      if (initial) {
        const payload: UpdateReminderPayload = { ...common };
        if (kind === "recurring_pre") {
          payload.offsetDays = Number(offsetDaysText);
        } else {
          payload.dueAt = new Date(dueAtText).toISOString();
        }
        await onUpdate(initial.id, payload);
      } else if (kind === "recurring_pre") {
        const payload: CreatePersonalReminderPayload | CreateGroupReminderPayload = {
          ...common,
          type: "recurring_pre",
          offsetDays: Number(offsetDaysText),
          recurringRuleId,
        };
        if (isGroup) {
          await onCreate(payload as CreateGroupReminderPayload);
        } else {
          await onCreate(payload as CreatePersonalReminderPayload);
        }
      } else if (isGroup) {
        const payload: CreateGroupReminderPayload = {
          ...common,
          type: kind === "settlement" ? "settlement" : "balance",
          dueAt: new Date(dueAtText).toISOString(),
          ...(kind === "settlement" ? { relatedSettlementId } : {}),
        };
        await onCreate(payload);
      } else {
        const payload: CreatePersonalReminderPayload = {
          ...common,
          type: "personal",
          dueAt: new Date(dueAtText).toISOString(),
        };
        await onCreate(payload);
      }
      onCompleted();
    } catch (submitFailure) {
      setSubmitError(getErrorMessage(submitFailure));
      setIsSaving(false);
    }
  };

  return (
    <form className="card expense-form" onSubmit={handleSubmit} noValidate>
      <h2 className="card__title">{isEditing ? "Edit reminder" : "New reminder"}</h2>

      {submitError && <Banner tone="error">{submitError}</Banner>}

      <div className="form">
        <div className={`field${fieldErrors.title ? " field--invalid" : ""}`}>
          <label htmlFor="reminder-title">Title</label>
          <input
            id="reminder-title"
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What should this remind you about?"
          />
          {fieldErrors.title && <p className="field__error">{fieldErrors.title}</p>}
        </div>

        <div className="field">
          <label htmlFor="reminder-message">Note (optional)</label>
          <textarea
            id="reminder-message"
            rows={3}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Context that helps when the reminder fires."
          />
          {fieldErrors.message && <p className="field__error">{fieldErrors.message}</p>}
        </div>

        <div>
          <p className="form-hint">Reminder type</p>
          <div className="expense-methods" role="group" aria-label="Reminder type">
            {allowedDefaultTypes.map((option) => (
              <label key={option} className={`expense-method${kind === option ? " expense-method--active" : ""}`}>
                <input
                  type="radio"
                  name="reminder-type"
                  value={option}
                  checked={kind === option}
                  disabled={isEditing}
                  onChange={() => {
                    setKind(option);
                    setFieldErrors({});
                  }}
                />
                {uppercaseFirst(option)}
              </label>
            ))}
          </div>
          <p className="form-hint">
            {kind === "personal" && "A one-time nudge for yourself."}
            {kind === "settlement" && "Reminds you to close out a specific settlement in this group."}
            {kind === "balance" && "Fires only if you still owe (or are owed) money in this group."}
            {kind === "recurring_pre" && "Fires shortly before a matching recurring rule is recorded."}
          </p>
        </div>

        {kind === "recurring_pre" ? (
          <>
            <div className="expense-form__row">
              <div className={`field${fieldErrors.offset ? " field--invalid" : ""}`}>
                <label htmlFor="reminder-offset">Remind before (days)</label>
                <input
                  id="reminder-offset"
                  type="number"
                  min={0}
                  max={60}
                  value={offsetDaysText}
                  onChange={(event) => setOffsetDaysText(event.target.value)}
                />
                {fieldErrors.offset && <p className="field__error">{fieldErrors.offset}</p>}
              </div>
              <div className={`field${fieldErrors.rule ? " field--invalid" : ""}`}>
                <label htmlFor="reminder-rule">Recurring rule</label>
                <select
                  id="reminder-rule"
                  value={recurringRuleId}
                  onChange={(event) => setRecurringRuleId(event.target.value)}
                >
                  <option value="" disabled>
                    {rules.length === 0 ? "No recurring rules yet" : "Select a rule…"}
                  </option>
                  {rules.map((rule) => (
                    <option key={rule.id} value={rule.id}>
                      {rule.title} · {RECURRING_FREQUENCY_LABELS[rule.frequency]}
                      {rule.active ? "" : " (paused)"}
                    </option>
                  ))}
                </select>
                {fieldErrors.rule && <p className="field__error">{fieldErrors.rule}</p>}
              </div>
            </div>
            <p className="form-hint">
              The reminder refires before every occurrence of the rule (missed windows are never backfilled).
            </p>
          </>
        ) : (
          <>
            {kind === "settlement" && (
              <div className={`field${fieldErrors.settlement ? " field--invalid" : ""}`}>
                <label htmlFor="reminder-settlement">Settlement</label>
                <select
                  id="reminder-settlement"
                  value={relatedSettlementId}
                  onChange={(event) => setRelatedSettlementId(event.target.value)}
                >
                  <option value="" disabled>
                    {settlements === null ? "Loading settlements…" : "Select a settlement…"}
                  </option>
                  {(settlements ?? []).map((settlement) => (
                    <option key={settlement.id} value={settlement.id}>
                      {memberName(settlement.payerId)} → {memberName(settlement.receiverId)} ·{" "}
                      {formatMoney(settlement.amountMinor, settlement.currency)} · {formatDayKey(settlement.date)}
                    </option>
                  ))}
                </select>
                {fieldErrors.settlement && <p className="field__error">{fieldErrors.settlement}</p>}
              </div>
            )}

            <div className={`field${fieldErrors.due ? " field--invalid" : ""}`}>
              <label htmlFor="reminder-due">Trigger date and time</label>
              <input
                id="reminder-due"
                type="datetime-local"
                value={dueAtText}
                onChange={(event) => setDueAtText(event.target.value)}
              />
              {fieldErrors.due && <p className="field__error">{fieldErrors.due}</p>}
            </div>

            <p className="form-hint">
              {kind === "settlement" && "Fires once at this time while the settlement is still unsettled, then turns off."}
              {kind === "balance" && "Fires once at this time — but only if you still have an outstanding balance."}
              {kind === "personal" && "One-time; when it fires, a notification is added and the reminder turns off."}
            </p>
          </>
        )}

        <div className="form__actions">
          <button className="btn" type="submit" disabled={isSaving}>
            {isSaving ? "Saving…" : isEditing ? "Save changes" : "Create reminder"}
          </button>
          <button className="btn btn--secondary" type="button" onClick={onCancel} disabled={isSaving}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}