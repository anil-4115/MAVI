import { Types } from "mongoose";
import { ApiError } from "../../utils/ApiError.js";
import { Group, type GroupDocument } from "../groups/group.model.js";
import { RecurringRule, type RecurringRuleDocument } from "../recurring/recurring.model.js";
import { Settlement } from "../settlements/settlement.model.js";
import { getGroupBalances } from "../balances/balances.service.js";
import { notify } from "../notifications/notification.service.js";
import {
  PERSONAL_NOTIFICATION_GROUP,
  REMINDER_TYPE_LABELS,
  type GenerateNowResult,
  type PublicReminder,
} from "./reminder.types.js";
import {
  MANUAL_TRIGGER_KEY,
  buildReminderNotificationContent,
  dayKeyOf,
  oneTimeTriggerKey,
  preReminderTarget,
  recurringPreTriggerKey,
  todayUtcDayKey,
} from "./reminder.logic.js";
import {
  Reminder,
  ReminderTrigger,
  type ReminderDocument,
} from "./reminder.model.js";
import type { CreateReminderInput, UpdateReminderInput } from "./reminder.validation.js";

/* --------------------------------- helpers -------------------------------- */

const isDuplicateKeyError = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;

const findGroupOrThrow = async (groupId: string): Promise<GroupDocument> => {
  const group = await Group.findById(groupId);
  if (!group) {
    throw new ApiError(404, "Group not found");
  }
  return group as unknown as GroupDocument;
};

const getMembership = (group: GroupDocument, userId: string) =>
  group.members.find((m) => m.userId.toString() === userId);

/** Active member only; uniform 404 so non-members cannot probe group existence. */
const assertActorActive = (group: GroupDocument, actorId: string): void => {
  const member = getMembership(group, actorId);
  if (!member || member.status !== "active") {
    throw new ApiError(404, "Group not found");
  }
};

const ensureWritable = (group: GroupDocument): void => {
  if (group.archived) {
    throw new ApiError(409, "Archived groups are read-only");
  }
};

const getOwnerId = (group: GroupDocument): string | null => {
  const owner = group.members.find((m) => m.role === "owner" && m.status === "active");
  return owner ? owner.userId.toString() : null;
};

const canManageReminder = (
  reminder: ReminderDocument,
  actorId: string,
  groupOwnerId: string | null,
): boolean => reminder.owner.toString() === actorId || groupOwnerId === actorId;

/** Warning: reminder creator or group owner; requires active membership first. */
const assertCanManageReminder = (
  group: GroupDocument,
  reminder: ReminderDocument,
  actorId: string,
): void => {
  assertActorActive(group, actorId);
  if (!canManageReminder(reminder, actorId, getOwnerId(group))) {
    throw new ApiError(403, "Only the reminder creator or the group owner can manage this reminder");
  }
};

const assertValidObjectId = (value: string, label: string): void => {
  if (!Types.ObjectId.isValid(value)) {
    throw new ApiError(400, `${label} must be a valid id`);
  }
};

const findPersonalReminderOrThrow = async (
  ownerId: string,
  reminderId: string,
): Promise<ReminderDocument> => {
  const reminder = (await Reminder.findOne({
    _id: reminderId,
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
  })) as unknown as ReminderDocument | null;
  if (!reminder) {
    throw new ApiError(404, "Reminder not found");
  }
  return reminder;
};

const findGroupReminderOrThrow = async (
  groupId: string,
  reminderId: string,
): Promise<ReminderDocument> => {
  const reminder = (await Reminder.findOne({
    _id: reminderId,
    group: new Types.ObjectId(groupId),
    scope: "group",
  })) as unknown as ReminderDocument | null;
  if (!reminder) {
    throw new ApiError(404, "Reminder not found");
  }
  return reminder;
};

const toPublicReminder = (reminder: ReminderDocument, canManage: boolean): PublicReminder => ({
  id: reminder._id.toString(),
  owner: reminder.owner.toString(),
  scope: reminder.scope,
  type: reminder.type,
  group: reminder.group ? reminder.group.toString() : null,
  recurringRuleId: reminder.recurringRule ? reminder.recurringRule.toString() : null,
  relatedSettlementId: reminder.relatedSettlement ? reminder.relatedSettlement.toString() : null,
  title: reminder.title,
  message: reminder.message,
  dueAt: reminder.dueAt ? reminder.dueAt.toISOString() : null,
  offsetDays: reminder.offsetDays,
  nextTriggerAt: reminder.nextTriggerAt ? reminder.nextTriggerAt.toISOString() : null,
  active: reminder.active,
  lastTriggeredAt: reminder.lastTriggeredAt ? reminder.lastTriggeredAt.toISOString() : null,
  triggeredCount: reminder.triggeredCount,
  canManage,
  createdAt: reminder.createdAt.toISOString(),
  updatedAt: reminder.updatedAt.toISOString(),
});

/* ------------------------------ cross references --------------------------- */

const loadSettlementForReminder = async (groupId: string, settlementId: string): Promise<void> => {
  assertValidObjectId(settlementId, "Settlement");
  const settlement = await Settlement.findOne({
    _id: settlementId,
    group: new Types.ObjectId(groupId),
  });
  if (!settlement) {
    throw new ApiError(400, "The referenced settlement does not exist in this group");
  }
  if (settlement.status === "cancelled") {
    throw new ApiError(400, "The referenced settlement is cancelled and can no longer be reminded");
  }
};

const loadRecurringRuleForReminder = async (
  ownerId: string,
  groupId: string | null,
  ruleId: string,
): Promise<RecurringRuleDocument> => {
  assertValidObjectId(ruleId, "Recurring rule");
  const filter: Record<string, unknown> = { _id: ruleId };
  if (groupId === null) {
    filter.owner = new Types.ObjectId(ownerId);
    filter.group = null;
  } else {
    filter.group = new Types.ObjectId(groupId);
  }
  const rule = (await RecurringRule.findOne(filter)) as unknown as RecurringRuleDocument | null;
  if (!rule) {
    throw new ApiError(400, "The referenced recurring rule does not exist here");
  }
  return rule;
};

/* ---------------------------------- create -------------------------------- */

export async function createPersonalReminder(
  actorId: string,
  input: CreateReminderInput,
): Promise<PublicReminder> {
  const isPre = input.type === "recurring_pre";

  // Validation guarantees the correlated fields for each type.
  let recurringRuleRef: Types.ObjectId | null = null;
  let nextTriggerAt: Date | null = null;
  if (isPre) {
    const ruleId = input.recurringRuleId as string;
    const offsetDays = input.offsetDays as number;
    const rule = await loadRecurringRuleForReminder(actorId, null, ruleId);
    recurringRuleRef = new Types.ObjectId(ruleId);
    nextTriggerAt = preReminderTarget(rule.nextOccurrence, offsetDays);
  } else {
    nextTriggerAt = input.dueAt;
  }

  const reminder = (await Reminder.create({
    owner: new Types.ObjectId(actorId),
    scope: "personal",
    type: input.type,
    group: null,
    recurringRule: recurringRuleRef,
    relatedSettlement: null,
    title: input.title,
    message: input.message,
    dueAt: isPre ? null : input.dueAt,
    offsetDays: isPre ? input.offsetDays : null,
    nextTriggerAt,
    active: true,
    lastTriggeredAt: null,
    triggeredCount: 0,
  })) as unknown as ReminderDocument;

  return toPublicReminder(reminder, true);
}

export async function createGroupReminder(
  groupId: string,
  actorId: string,
  input: CreateReminderInput,
): Promise<PublicReminder> {
  const group = await findGroupOrThrow(groupId);
  ensureWritable(group);
  assertActorActive(group, actorId);

  let recurringRuleRef: Types.ObjectId | null = null;
  let relatedSettlementRef: Types.ObjectId | null = null;
  let nextTriggerAt: Date | null = null;

  switch (input.type) {
    case "personal":
      throw new ApiError(400, "Group reminders cannot be of type personal");
    case "settlement": {
      const settlementId = input.relatedSettlementId as string;
      await loadSettlementForReminder(groupId, settlementId);
      relatedSettlementRef = new Types.ObjectId(settlementId);
      nextTriggerAt = input.dueAt;
      break;
    }
    case "balance":
      nextTriggerAt = input.dueAt;
      break;
    case "recurring_pre": {
      const ruleId = input.recurringRuleId as string;
      const offsetDays = input.offsetDays as number;
      const rule = await loadRecurringRuleForReminder(actorId, groupId, ruleId);
      recurringRuleRef = new Types.ObjectId(ruleId);
      nextTriggerAt = preReminderTarget(rule.nextOccurrence, offsetDays);
      break;
    }
  }

  const reminder = (await Reminder.create({
    owner: new Types.ObjectId(actorId),
    scope: "group",
    type: input.type,
    group: group._id,
    recurringRule: recurringRuleRef,
    relatedSettlement: relatedSettlementRef,
    title: input.title,
    message: input.message,
    dueAt: input.type === "recurring_pre" ? null : input.dueAt,
    offsetDays: input.type === "recurring_pre" ? input.offsetDays : null,
    nextTriggerAt,
    active: true,
    lastTriggeredAt: null,
    triggeredCount: 0,
  })) as unknown as ReminderDocument;

  return toPublicReminder(reminder, true);
}

/* ----------------------------------- list --------------------------------- */

export async function listPersonalReminders(ownerId: string): Promise<PublicReminder[]> {
  const reminders = (await Reminder.find({
    owner: new Types.ObjectId(ownerId),
    scope: "personal",
  }).sort({ createdAt: -1, _id: -1 })) as unknown as ReminderDocument[];

  return reminders.map((reminder) => toPublicReminder(reminder, true));
}

export async function listGroupReminders(groupId: string, viewerId: string): Promise<PublicReminder[]> {
  const group = await findGroupOrThrow(groupId);
  assertActorActive(group, viewerId);

  const ownerId = getOwnerId(group);
  const reminders = (await Reminder.find({
    group: group._id,
    scope: "group",
  }).sort({ createdAt: -1, _id: -1 })) as unknown as ReminderDocument[];

  return reminders.map((reminder) => toPublicReminder(reminder, canManageReminder(reminder, viewerId, ownerId)));
}

/* ----------------------------------- get ---------------------------------- */

export async function getPersonalReminder(ownerId: string, reminderId: string): Promise<PublicReminder> {
  const reminder = await findPersonalReminderOrThrow(ownerId, reminderId);
  return toPublicReminder(reminder, true);
}

export async function getGroupReminder(
  groupId: string,
  reminderId: string,
  viewerId: string,
): Promise<PublicReminder> {
  const group = await findGroupOrThrow(groupId);
  const reminder = await findGroupReminderOrThrow(groupId, reminderId);
  assertActorActive(group, viewerId);
  return toPublicReminder(reminder, canManageReminder(reminder, viewerId, getOwnerId(group)));
}

/* ---------------------------------- update -------------------------------- */

const applyReminderEdits = async (
  reminder: ReminderDocument,
  input: UpdateReminderInput,
  ownerId: string,
  groupId: string | null,
): Promise<void> => {
  if (input.title !== undefined) reminder.title = input.title;
  if (input.message !== undefined) reminder.message = input.message;

  if (reminder.type === "recurring_pre") {
    if (input.offsetDays !== undefined) {
      const ruleId = reminder.recurringRule;
      if (!ruleId) {
        throw new ApiError(400, "The linked recurring rule no longer exists");
      }
      const rule =
        groupId === null
          ? await loadRecurringRuleForReminder(ownerId, null, ruleId.toString())
          : await loadRecurringRuleForReminder(ownerId, groupId, ruleId.toString());
      reminder.offsetDays = input.offsetDays;
      reminder.nextTriggerAt = preReminderTarget(rule.nextOccurrence, input.offsetDays);
    }
  } else if (input.dueAt !== undefined) {
    reminder.dueAt = input.dueAt;
    reminder.nextTriggerAt = input.dueAt;
  }
};

export async function updatePersonalReminder(
  ownerId: string,
  reminderId: string,
  input: UpdateReminderInput,
): Promise<PublicReminder> {
  const reminder = await findPersonalReminderOrThrow(ownerId, reminderId);
  await applyReminderEdits(reminder, input, ownerId, null);
  await reminder.save();
  return toPublicReminder(reminder, true);
}

export async function updateGroupReminder(
  groupId: string,
  reminderId: string,
  actorId: string,
  input: UpdateReminderInput,
): Promise<PublicReminder> {
  const group = await findGroupOrThrow(groupId);
  const reminder = await findGroupReminderOrThrow(groupId, reminderId);
  ensureWritable(group);
  assertCanManageReminder(group, reminder, actorId);
  await applyReminderEdits(reminder, input, actorId, groupId);
  await reminder.save();
  return toPublicReminder(reminder, true);
}

/* ---------------------------------- delete -------------------------------- */

const deleteReminderAndLedger = async (reminder: ReminderDocument): Promise<void> => {
  const reminderId = reminder._id;
  await ReminderTrigger.deleteMany({ reminder: reminderId });
  await Reminder.deleteOne({ _id: reminderId });
};

export async function deletePersonalReminder(ownerId: string, reminderId: string): Promise<void> {
  const reminder = await findPersonalReminderOrThrow(ownerId, reminderId);
  await deleteReminderAndLedger(reminder);
}

export async function deleteGroupReminder(
  groupId: string,
  reminderId: string,
  actorId: string,
): Promise<void> {
  const group = await findGroupOrThrow(groupId);
  const reminder = await findGroupReminderOrThrow(groupId, reminderId);
  ensureWritable(group);
  assertCanManageReminder(group, reminder, actorId);
  await deleteReminderAndLedger(reminder);
}

/* -------------------------------- pause/resume ----------------------------- */

const resumeReminder = async (reminder: ReminderDocument, ownerId: string, groupId: string | null) => {
  if (reminder.type === "recurring_pre") {
    const ruleId = reminder.recurringRule;
    if (!ruleId) {
      throw new ApiError(400, "The linked recurring rule no longer exists");
    }
    const rule =
      groupId === null
        ? await loadRecurringRuleForReminder(ownerId, null, ruleId.toString())
        : await loadRecurringRuleForReminder(ownerId, groupId, ruleId.toString());
    reminder.nextTriggerAt = preReminderTarget(rule.nextOccurrence, reminder.offsetDays as number);
    reminder.active = true;
    return;
  }
  if (reminder.dueAt === null) {
    throw new ApiError(409, "This reminder has no trigger time");
  }
  const alreadyFired = await ReminderTrigger.exists({ reminder: reminder._id });
  if (alreadyFired) {
    throw new ApiError(409, "This reminder has already been triggered; it cannot be resumed");
  }
  reminder.nextTriggerAt = reminder.dueAt;
  reminder.active = true;
};

export async function setPersonalReminderActive(
  ownerId: string,
  reminderId: string,
  active: boolean,
): Promise<PublicReminder> {
  const reminder = await findPersonalReminderOrThrow(ownerId, reminderId);
  if (reminder.active === active) {
    return toPublicReminder(reminder, true);
  }
  if (active) {
    await resumeReminder(reminder, ownerId, null);
  } else {
    reminder.active = false;
  }
  await reminder.save();
  return toPublicReminder(reminder, true);
}

export async function setGroupReminderActive(
  groupId: string,
  reminderId: string,
  actorId: string,
  active: boolean,
): Promise<PublicReminder> {
  const group = await findGroupOrThrow(groupId);
  const reminder = await findGroupReminderOrThrow(groupId, reminderId);
  ensureWritable(group);
  assertCanManageReminder(group, reminder, actorId);

  if (reminder.active === active) {
    return toPublicReminder(reminder, true);
  }
  if (active) {
    await resumeReminder(reminder, actorId, groupId);
  } else {
    reminder.active = false;
  }
  await reminder.save();
  return toPublicReminder(reminder, true);
}

/* ------------------------------- generate now ------------------------------ */

const generateNowInternal = async (reminder: ReminderDocument): Promise<GenerateNowResult> => {
  if (reminder.type === "recurring_pre") {
    throw new ApiError(409, "Generate now is only supported for one-time reminders");
  }
  if (!reminder.active) {
    throw new ApiError(409, "This reminder is paused");
  }
  return fireOneTime(reminder, MANUAL_TRIGGER_KEY);
};

export async function generatePersonalReminderNow(
  ownerId: string,
  reminderId: string,
): Promise<GenerateNowResult> {
  const reminder = await findPersonalReminderOrThrow(ownerId, reminderId);
  return generateNowInternal(reminder);
}

export async function generateGroupReminderNow(
  groupId: string,
  reminderId: string,
  actorId: string,
): Promise<GenerateNowResult> {
  const group = await findGroupOrThrow(groupId);
  const reminder = await findGroupReminderOrThrow(groupId, reminderId);
  ensureWritable(group);
  assertCanManageReminder(group, reminder, actorId);
  return generateNowInternal(reminder);
}

/* ------------------------------- group lifecycle --------------------------- */

/**
 * Pause every reminder created by `userId` inside `groupId` when the member
 * leaves or is removed, mirroring the recurring-rule lifecycle (P4): their
 * reminders stop without history or definitions being deleted.
 */
export async function pauseRemindersForLeavingMember(groupId: string, userId: string): Promise<void> {
  await Reminder.updateMany(
    { group: new Types.ObjectId(groupId), owner: new Types.ObjectId(userId), active: true },
    { $set: { active: false } },
  );
}

/** Remove all reminders + trigger ledger for a group being purged. */
export async function deleteGroupReminderData(groupId: string): Promise<void> {
  const groupObjectId = new Types.ObjectId(groupId);
  const reminders = await Reminder.find({ group: groupObjectId }).select("_id");
  const reminderIds = reminders.map((r) => r._id);
  if (reminderIds.length > 0) {
    await ReminderTrigger.deleteMany({ reminder: { $in: reminderIds } });
  }
  await Reminder.deleteMany({ group: groupObjectId });
}

/* ------------------------------- scheduler core ---------------------------- */

const markInactive = async (reminder: ReminderDocument): Promise<void> => {
  await Reminder.updateOne(
    { _id: reminder._id, active: true },
    { $set: { active: false, nextTriggerAt: null } },
  );
};

/**
 * Deliver a reminder notification (fire-safe, like all notification writes).
 * The reminder is deactivated after its one-time firing.
 */
const deliverReminder = async (reminder: ReminderDocument, groupName: string | null): Promise<void> => {
  const content = buildReminderNotificationContent(reminder, groupName);
  await notify([
    {
      recipientId: reminder.owner.toString(),
      type: "reminder",
      groupId: reminder.group ? reminder.group.toString() : PERSONAL_NOTIFICATION_GROUP,
      actorId: reminder.owner.toString(),
      metadata: {
        reminderId: reminder._id.toString(),
        reminderType: reminder.type,
        reminderTypeLabel: REMINDER_TYPE_LABELS[reminder.type],
        title: content.title,
        message: content.message,
        group: content.groupName ?? undefined,
        link: content.link,
      },
    },
  ]);
};

interface RelevanceEvaluation {
  skip: boolean;
  meaningful: boolean;
  groupName: string | null;
}

/**
 * Determine whether a one-time reminder still deserves to fire. Group-scope
 * reminders skip silently while their group is archived (definitions are kept
 * and re-arm on restore); a settlement that vanished/was cancelled or an owner
 * with no outstanding balance deactivates the reminder without a notification.
 */
async function evaluateOneTimeRelevance(reminder: ReminderDocument): Promise<RelevanceEvaluation> {
  if (reminder.type === "personal") {
    return { skip: false, meaningful: true, groupName: null };
  }

  const group = await Group.findById(reminder.group);
  if (!group || group.archived) {
    return { skip: true, meaningful: false, groupName: null };
  }

  if (reminder.type === "settlement") {
    const settlement = await Settlement.findOne({
      _id: reminder.relatedSettlement,
      group: group._id,
    });
    if (!settlement || settlement.status === "cancelled") {
      return { skip: false, meaningful: false, groupName: group.name };
    }
    return { skip: false, meaningful: true, groupName: group.name };
  }

  try {
    const balances = await getGroupBalances(group._id.toString(), reminder.owner.toString());
    const meaningful = balances.currentUser.netMinor !== 0;
    return { skip: false, meaningful, groupName: group.name };
  } catch {
    // Owner is no longer an active member: the reminder is no longer relevant.
    return { skip: false, meaningful: false, groupName: group.name };
  }
}

/**
 * Fire a one-time reminder. Relevance is evaluated BEFORE the claim is
 * inserted: while a group is archived the reminder is skipped without burning
 * its slot, so it re-arms when the group is restored. Once the reminder is
 * relevant, the claim is inserted BEFORE delivery so concurrent scheduler runs
 * (or a manual generate-now racing the scheduler) can never double-notify. On
 * evaluation failure the reminder is safely deactivated.
 */
async function fireOneTime(
  reminder: ReminderDocument,
  claimKey: string,
): Promise<GenerateNowResult> {
  let evaluation: RelevanceEvaluation;
  try {
    evaluation = await evaluateOneTimeRelevance(reminder);
  } catch (err) {
    await markInactive(reminder);
    throw err;
  }

  if (evaluation.skip) {
    return { delivered: false, skipped: true, deactivated: false };
  }
  if (!evaluation.meaningful) {
    await markInactive(reminder);
    return { delivered: false, skipped: false, deactivated: true };
  }

  try {
    await ReminderTrigger.create({ reminder: reminder._id, triggerKey: claimKey });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return { delivered: false, skipped: true, deactivated: false };
  }

  await deliverReminder(reminder, evaluation.groupName);
  await Reminder.updateOne(
    { _id: reminder._id, active: true },
    {
      $set: {
        active: false,
        nextTriggerAt: null,
        lastTriggeredAt: new Date(),
      },
      $inc: { triggeredCount: 1 },
    },
  );
  return { delivered: true, skipped: false, deactivated: true };
}

/**
 * Evaluate a recurring-head reminder against its rule's next occurrence.
 * Claim key is per-occurrence, so it fires at most once per occurrence and
 * missed windows are never backfilled. The reminder stays active and re-arms
 * when the rule advances.
 */
async function fireRecurringPre(
  reminder: ReminderDocument,
  todayKey: string,
): Promise<GenerateNowResult> {
  const rule = await RecurringRule.findById(reminder.recurringRule);
  if (!rule) {
    await markInactive(reminder);
    return { delivered: false, skipped: false, deactivated: true };
  }
  const offsetDays = reminder.offsetDays;
  if (offsetDays === null) {
    // Corrupt definition; never ring it again.
    await markInactive(reminder);
    return { delivered: false, skipped: false, deactivated: true };
  }
  const occurrenceKey = rule.nextOccurrence;
  const target = preReminderTarget(occurrenceKey, offsetDays);
  const targetKey = dayKeyOf(target);

  if (reminder.group) {
    const group = await Group.findById(reminder.group);
    if (!group || group.archived) {
      return { delivered: false, skipped: true, deactivated: false };
    }
  }

  if (todayKey < targetKey) {
    // Window has not been reached yet; keep the display date accurate.
    await Reminder.updateOne({ _id: reminder._id }, { $set: { nextTriggerAt: target } });
    return { delivered: false, skipped: true, deactivated: false };
  }

  try {
    await ReminderTrigger.create({
      reminder: reminder._id,
      triggerKey: recurringPreTriggerKey(occurrenceKey),
    });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    return { delivered: false, skipped: true, deactivated: false };
  }

  if (todayKey > occurrenceKey) {
    // Missed that occurrence's pre-window entirely; never backfill.
    await Reminder.updateOne({ _id: reminder._id }, { $set: { nextTriggerAt: target } });
    return { delivered: false, skipped: true, deactivated: false };
  }

  const groupName = reminder.group
    ? (await Group.findById(reminder.group))?.name ?? null
    : null;
  await deliverReminder(reminder, groupName);
  await Reminder.updateOne(
    { _id: reminder._id },
    {
      $set: {
        lastTriggeredAt: new Date(),
        nextTriggerAt: target,
      },
      $inc: { triggeredCount: 1 },
    },
  );
  return { delivered: true, skipped: false, deactivated: false };
}

export interface ReminderScheduleSummary {
  scanned: number;
  delivered: number;
  skipped: number;
  deactivated: number;
  failed: number;
}

/**
 * One-shot scheduler entry point for reminders. Runs the due one-time
 * reminders first, then evaluates recurring-head reminders against their rules'
 * next occurrences. Per-reminder failures are logged without sensitive data and
 * never abort the batch.
 */
export async function processDueReminders(now = new Date()): Promise<ReminderScheduleSummary> {
  const summary: ReminderScheduleSummary = { scanned: 0, delivered: 0, skipped: 0, deactivated: 0, failed: 0 };

  const oneTime = (await Reminder.find({
    active: true,
    type: { $in: ["personal", "settlement", "balance"] },
    nextTriggerAt: { $lte: now, $ne: null },
  })) as unknown as ReminderDocument[];

  for (const reminder of oneTime) {
    summary.scanned++;
    if (!reminder.nextTriggerAt) {
      // Defensive: never scanned a scheduled slot without a date.
      summary.skipped++;
      continue;
    }
    try {
      const result = await fireOneTime(reminder, oneTimeTriggerKey(reminder.nextTriggerAt));
      if (result.delivered) summary.delivered++;
      else if (result.skipped) summary.skipped++;
      if (result.deactivated) summary.deactivated++;
    } catch (err) {
      summary.failed++;
      await markInactive(reminder).catch(() => undefined);
      console.error(
        `[reminders] failed to fire reminder ${reminder._id.toString()}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  const pre = (await Reminder.find({ active: true, type: "recurring_pre" })) as unknown as ReminderDocument[];
  const todayKey = todayUtcDayKey();

  for (const reminder of pre) {
    summary.scanned++;
    try {
      const result = await fireRecurringPre(reminder, todayKey);
      if (result.delivered) summary.delivered++;
      else if (result.skipped) summary.skipped++;
      if (result.deactivated) summary.deactivated++;
    } catch (err) {
      summary.failed++;
      await markInactive(reminder).catch(() => undefined);
      console.error(
        `[reminders] failed to process reminder ${reminder._id.toString()}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return summary;
}