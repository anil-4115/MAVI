import { useCallback, useEffect, useState } from "react";
import { getErrorMessage } from "../../../services/api";
import {
  createGroupReminder,
  createPersonalReminder,
  deleteGroupReminder,
  deletePersonalReminder,
  generateGroupReminderNow,
  generatePersonalReminderNow,
  listGroupReminders,
  listPersonalReminders,
  pauseGroupReminder,
  pausePersonalReminder,
  resumeGroupReminder,
  resumePersonalReminder,
  updateGroupReminder,
  updatePersonalReminder,
  type CreateGroupReminderPayload,
  type CreatePersonalReminderPayload,
  type GenerateReminderNowResult,
  type PublicReminder,
  type UpdateReminderPayload,
} from "../api/remindersApi";

export type ReminderScope = { type: "personal" } | { type: "group"; groupId: string };

/**
 * Loads and mutates reminders for a single scope (personal or one group).
 * All network calls branch here so pages/components stay presentational. The
 * backend remains authoritative for authorization, relevance and idempotency.
 */
export function useReminders(scope: ReminderScope | null) {
  const [reminders, setReminders] = useState<PublicReminder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!scope) {
      setReminders(null);
      setError(null);
      return;
    }
    setError(null);
    setReminders(null);
    try {
      const next =
        scope.type === "personal"
          ? await listPersonalReminders()
          : await listGroupReminders(scope.groupId);
      setReminders(next);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  }, [scope]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create = useCallback(
    async (
      payload: CreatePersonalReminderPayload | CreateGroupReminderPayload,
    ): Promise<PublicReminder> => {
      if (!scope) {
        throw new Error("No reminder scope selected");
      }
      const reminder =
        scope.type === "personal"
          ? await createPersonalReminder(payload as CreatePersonalReminderPayload)
          : await createGroupReminder(scope.groupId, payload as CreateGroupReminderPayload);
      setReminders((current) => [reminder, ...(current ?? [])]);
      return reminder;
    },
    [scope],
  );

  const update = useCallback(
    async (reminderId: string, payload: UpdateReminderPayload): Promise<PublicReminder> => {
      if (!scope) {
        throw new Error("No reminder scope selected");
      }
      const reminder =
        scope.type === "personal"
          ? await updatePersonalReminder(reminderId, payload)
          : await updateGroupReminder(scope.groupId, reminderId, payload);
      setReminders((current) =>
        (current ?? []).map((entry) => (entry.id === reminder.id ? reminder : entry)),
      );
      return reminder;
    },
    [scope],
  );

  const remove = useCallback(
    async (reminderId: string): Promise<void> => {
      if (!scope) {
        throw new Error("No reminder scope selected");
      }
      if (scope.type === "personal") {
        await deletePersonalReminder(reminderId);
      } else {
        await deleteGroupReminder(scope.groupId, reminderId);
      }
      setReminders((current) => (current ?? []).filter((entry) => entry.id !== reminderId));
    },
    [scope],
  );

  const setActive = useCallback(
    async (reminderId: string, active: boolean): Promise<PublicReminder> => {
      if (!scope) {
        throw new Error("No reminder scope selected");
      }
      let reminder: PublicReminder;
      if (scope.type === "personal") {
        reminder = active ? await resumePersonalReminder(reminderId) : await pausePersonalReminder(reminderId);
      } else {
        reminder = active
          ? await resumeGroupReminder(scope.groupId, reminderId)
          : await pauseGroupReminder(scope.groupId, reminderId);
      }
      setReminders((current) =>
        (current ?? []).map((entry) => (entry.id === reminder.id ? reminder : entry)),
      );
      return reminder;
    },
    [scope],
  );

  const generateNow = useCallback(
    async (reminderId: string): Promise<GenerateReminderNowResult> => {
      if (!scope) {
        throw new Error("No reminder scope selected");
      }
      const result =
        scope.type === "personal"
          ? await generatePersonalReminderNow(reminderId)
          : await generateGroupReminderNow(scope.groupId, reminderId);
      await reload();
      return result;
    },
    [scope, reload],
  );

  return { reminders, error, reload, create, update, remove, setActive, generateNow };
}