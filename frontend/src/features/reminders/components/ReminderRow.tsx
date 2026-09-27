import { Icon } from "../../../components/ui/Icon";
import { formatDateTime } from "../../../lib/format";
import {
  REMINDER_TYPE_LABELS,
  type PublicReminder,
  type ReminderType,
} from "../api/remindersApi";

const ONE_TIME_TYPES: ReminderType[] = ["personal", "settlement", "balance"];

interface ReminderRowProps {
  reminder: PublicReminder;
  /** "Personal" or the owning group's name. */
  scopeLabel: string;
  /** Resolves a recurringRuleId to the rule's title (null when unknown). */
  ruleTitle: (ruleId: string | null) => string | null;
  busy: boolean;
  archived: boolean;
  onEdit: () => void;
  onToggleActive: () => void;
  onGenerateNow: () => void;
  onDelete: () => void;
}

export function ReminderRow({
  reminder,
  scopeLabel,
  ruleTitle,
  busy,
  archived,
  onEdit,
  onToggleActive,
  onGenerateNow,
  onDelete,
}: ReminderRowProps) {
  const isOneTime = ONE_TIME_TYPES.includes(reminder.type);
  const fired = !reminder.active && reminder.triggeredCount > 0;
  const canAct = reminder.canManage && !archived;
  const resolvedRule = ruleTitle(reminder.recurringRuleId);
  const untriggered = !fired && reminder.active === false;

  const statusBadge = fired
    ? "badge--muted"
    : reminder.active
      ? "badge--accent"
      : "badge--muted";

  const scheduleLine = () => {
    if (reminder.type === "recurring_pre") {
      const offset = reminder.offsetDays ?? 0;
      const when =
        offset === 0 ? "on the occurrence day" : `${offset} day${offset === 1 ? "" : "s"} before`;
      return `Fires ${when} of “${resolvedRule ?? "rule"}”`;
    }
    if (fired && reminder.lastTriggeredAt) {
      return `Fired on ${formatDateTime(reminder.lastTriggeredAt)}`;
    }
    if (reminder.dueAt) {
      return `${untriggered ? "Paused" : "Due"} ${formatDateTime(reminder.dueAt)}`;
    }
    return "No trigger time";
  };

  return (
    <li className="reminder-row">
      <div className="reminder-row__main">
        <div>
          <p className="row__primary">
            {reminder.title}
            <span className={`badge ${statusBadge}`}>
              {fired ? "Fired" : reminder.active ? "Active" : "Paused"}
            </span>
          </p>
          <p className="row__secondary">
            {REMINDER_TYPE_LABELS[reminder.type]} · {scopeLabel}
          </p>
          <p className="row__secondary">{scheduleLine()}</p>
          {reminder.type === "recurring_pre" && reminder.nextTriggerAt && (
            <p className="row__secondary">
              {reminder.active ? `Next window ${formatDateTime(reminder.nextTriggerAt)}` : "Not scheduled"}
            </p>
          )}
          {reminder.message && (
            <p className="row__secondary">{reminder.message.length > 90 ? `${reminder.message.slice(0, 90)}…` : reminder.message}</p>
          )}
        </div>
      </div>

      {canAct && (
        <div className="reminder-row__actions">
          {isOneTime && reminder.active && (
            <button className="btn btn--secondary btn--sm" type="button" disabled={busy} onClick={onGenerateNow}>
              <Icon name="bell-off" size={15} /> Fire now
            </button>
          )}
          {!fired && (
            <button className="btn btn--ghost btn--sm" type="button" disabled={busy} onClick={onToggleActive}>
              {reminder.active ? "Pause" : "Resume"}
            </button>
          )}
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