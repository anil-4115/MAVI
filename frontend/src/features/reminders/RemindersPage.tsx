import { useCallback, useEffect, useMemo, useState } from "react";
import { Banner } from "../../components/ui/Banner";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorState } from "../../components/ui/ErrorState";
import { Skeleton } from "../../components/ui/Skeleton";
import { Spinner } from "../../components/ui/Spinner";
import { useToast } from "../../components/ui/Toast";
import { getErrorMessage } from "../../services/api";
import { listGroupMembers, listGroups, type PublicGroup } from "../groups/api/groupsApi";
import { useRecurringRules } from "../recurring/hooks/useRecurring";
import type { PublicReminder } from "./api/remindersApi";
import { ReminderForm } from "./components/ReminderForm";
import { ReminderRow } from "./components/ReminderRow";
import { useReminders, type ReminderScope } from "./hooks/useReminders";
import "./reminders.css";

export function RemindersPage() {
  const { addToast } = useToast();

  const [groups, setGroups] = useState<PublicGroup[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>("personal");
  const [members, setMembers] = useState<{ userId: string; name: string }[] | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PublicReminder | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PublicReminder | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const scope = useMemo<ReminderScope>(
    () => (selected === "personal" ? { type: "personal" } : { type: "group", groupId: selected }),
    [selected],
  );
  const { reminders, error, reload, create, update, remove, setActive, generateNow } = useReminders(scope);
  const { rules: recurringRules } = useRecurringRules(scope);

  const selectedGroup = selected === "personal" ? null : groups?.find((group) => group.id === selected) ?? null;
  const scopeLabel = selected === "personal" ? "Personal" : selectedGroup?.name ?? "Group";
  const canWrite = selectedGroup?.archived !== true;

  const ruleTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const rule of recurringRules ?? []) {
      map.set(rule.id, rule.title);
    }
    return map;
  }, [recurringRules]);

  const ruleTitle = useCallback(
    (ruleId: string | null): string | null => (ruleId ? ruleTitles.get(ruleId) ?? null : null),
    [ruleTitles],
  );

  const memberName = useCallback(
    (userId: string): string => members?.find((member) => member.userId === userId)?.name ?? "Member",
    [members],
  );

  useEffect(() => {
    let cancelled = false;
    listGroups()
      .then((result) => {
        if (!cancelled) {
          setGroups(result);
          setGroupsError(null);
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setGroupsError(getErrorMessage(loadError));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setFormOpen(false);
    setEditing(null);
    setActionError(null);
    if (selected === "personal") {
      setMembers(null);
      return undefined;
    }
    let cancelled = false;
    setMembers(null);
    listGroupMembers(selected)
      .then((result) => {
        if (!cancelled) {
          setMembers(result.filter((member) => member.status === "active").map((member) => ({ userId: member.userId, name: member.name })));
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setActionError(getErrorMessage(loadError));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const handleGenerate = useCallback(
    async (reminder: PublicReminder) => {
      setBusyId(reminder.id);
      setActionError(null);
      try {
        const result = await generateNow(reminder.id);
        if (result.delivered) {
          addToast("Reminder notification sent.", "success");
        } else if (result.deactivated) {
          addToast("Reminder is no longer relevant and was deactivated.", "info");
        } else {
          addToast("Reminder window has not been reached.", "info");
        }
      } catch (runError) {
        setActionError(getErrorMessage(runError));
      } finally {
        setBusyId(null);
      }
    },
    [generateNow, addToast],
  );

  const handleToggle = useCallback(
    async (reminder: PublicReminder) => {
      setBusyId(reminder.id);
      setActionError(null);
      try {
        await setActive(reminder.id, !reminder.active);
        addToast(reminder.active ? "Reminder paused." : "Reminder resumed.", "success");
      } catch (toggleError) {
        setActionError(getErrorMessage(toggleError));
      } finally {
        setBusyId(null);
      }
    },
    [setActive, addToast],
  );

  const handleDelete = async () => {
    if (!deleteTarget) {
      return;
    }
    setIsDeleting(true);
    setActionError(null);
    try {
      await remove(deleteTarget.id);
      addToast("Reminder deleted. Notifications already sent were kept.", "success");
      setDeleteTarget(null);
    } catch (deleteError) {
      setActionError(getErrorMessage(deleteError));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (reminder: PublicReminder) => {
    setEditing(reminder);
    setFormOpen(true);
  };

  const handleCompleted = (wasEditing: boolean) => {
    setFormOpen(false);
    setEditing(null);
    addToast(wasEditing ? "Reminder updated." : "Reminder created.", "success");
  };

  const renderReminders = () => {
    if (error) {
      return <ErrorState message={error} onRetry={() => void reload()} />;
    }
    if (reminders === null || (selected !== "personal" && members === null)) {
      return <Spinner label="Loading reminders" />;
    }
    if (reminders.length === 0) {
      return (
        <EmptyState
          title="No reminders yet"
          description={
            selected === "personal"
              ? "Set a one-time nudge or link a reminder ahead of your recurring bills."
              : "Create reminders for settlements, balances or upcoming recurring bills in this group."
          }
          icon="bell-off"
        />
      );
    }
    return (
      <ul className="rows reminder-list">
        {reminders.map((reminder) => (
          <ReminderRow
            key={reminder.id}
            reminder={reminder}
            scopeLabel={scopeLabel}
            ruleTitle={ruleTitle}
            archived={!canWrite}
            busy={busyId === reminder.id}
            onEdit={() => openEdit(reminder)}
            onToggleActive={() => void handleToggle(reminder)}
            onGenerateNow={() => void handleGenerate(reminder)}
            onDelete={() => setDeleteTarget(reminder)}
          />
        ))}
      </ul>
    );
  };

  const showForm = formOpen && (selected === "personal" || members !== null);

  return (
    <div className="app-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Reminders</h1>
          <p className="page-subtitle">Get nudged for bills, settlements and balances.</p>
        </div>
      </header>

      {groupsError && <Banner tone="error">{groupsError}</Banner>}
      {actionError && <Banner tone="error">{actionError}</Banner>}

      {groups === null && !groupsError ? (
        <Skeleton variant="card" />
      ) : (
        <>
          <div className="reminder-toolbar">
            <div className="field reminder-toolbar__scope">
              <label htmlFor="reminder-scope">Showing</label>
              <select
                id="reminder-scope"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="personal">Personal</option>
                {groups?.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                    {group.archived ? " (archived)" : ""}
                  </option>
                ))}
              </select>
            </div>
            {!showForm && (
              <button
                className="btn btn--sm"
                type="button"
                disabled={!canWrite || (selected !== "personal" && members === null)}
                onClick={openCreate}
              >
                New reminder
              </button>
            )}
          </div>

          {!canWrite && (
            <p className="form-hint">This group is archived, so reminders are read-only.</p>
          )}

          {showForm ? (
            <ReminderForm
              key={editing?.id ?? "new"}
              scope={scope}
              memberName={memberName}
              rules={recurringRules ?? []}
              initial={editing}
              onCreate={create}
              onUpdate={update}
              onCompleted={() => handleCompleted(Boolean(editing))}
              onCancel={() => {
                setFormOpen(false);
                setEditing(null);
              }}
            />
          ) : (
            <section className="card">{renderReminders()}</section>
          )}
        </>
      )}

      {deleteTarget && (
        <ConfirmDialog
          open
          title={`Delete “${deleteTarget.title}”?`}
          message="The reminder and its schedule are removed. Any notification already sent is kept. This cannot be undone."
          confirmLabel="Delete reminder"
          busy={isDeleting}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}