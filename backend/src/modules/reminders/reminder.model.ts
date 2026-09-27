import { Schema, model, type HydratedDocument } from "mongoose";
import {
  REMINDER_SCOPES,
  REMINDER_TYPES,
  type IReminder,
  type IReminderTrigger,
} from "./reminder.types.js";

const reminderSchema = new Schema<IReminder>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    scope: { type: String, enum: REMINDER_SCOPES, required: true },
    type: { type: String, enum: REMINDER_TYPES, required: true },
    group: { type: Schema.Types.ObjectId, ref: "Group", default: null },
    recurringRule: { type: Schema.Types.ObjectId, ref: "RecurringRule", default: null },
    relatedSettlement: { type: Schema.Types.ObjectId, ref: "Settlement", default: null },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    message: { type: String, default: "", trim: true, maxlength: 400 },
    dueAt: { type: Date, default: null },
    offsetDays: { type: Number, default: null },
    nextTriggerAt: { type: Date, default: null },
    active: { type: Boolean, default: true },
    lastTriggeredAt: { type: Date, default: null },
    triggeredCount: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false }
);

// Scheduler scans active reminders by due-next; feature reads scope by owner/group.
reminderSchema.index({ active: 1, nextTriggerAt: 1 });
reminderSchema.index({ owner: 1, scope: 1, active: 1 });
reminderSchema.index({ group: 1, active: 1 });
reminderSchema.index({ recurringRule: 1, active: 1 });

export const Reminder = model<IReminder>("Reminder", reminderSchema);
export type ReminderDocument = HydratedDocument<IReminder>;

/**
 * Idempotency ledger. The unique {reminder, triggerKey} pair guarantees that a
 * reminder fires at most once per scheduled slot even if two scheduler runs
 * race or a "generate now" overlaps with a scheduled firing. The claim row is
 * inserted BEFORE delivery, mirroring the recurring-generation pattern.
 */
const reminderTriggerSchema = new Schema<IReminderTrigger>(
  {
    reminder: { type: Schema.Types.ObjectId, ref: "Reminder", required: true },
    triggerKey: { type: String, required: true },
  },
  { timestamps: true, versionKey: false }
);

reminderTriggerSchema.index({ reminder: 1, triggerKey: 1 }, { unique: true });

export const ReminderTrigger = model<IReminderTrigger>("ReminderTrigger", reminderTriggerSchema);
export type ReminderTriggerDocument = HydratedDocument<IReminderTrigger>;