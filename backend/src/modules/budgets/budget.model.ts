import { Schema, model, type HydratedDocument } from "mongoose";
import { ALERT_LEVELS, BUDGET_SCOPES, type IBudget, type IBudgetAlertLedger } from "./budget.types.js";
import { SPENDING_CATEGORIES } from "../analytics/analytics.types.js";

const budgetSchema = new Schema<IBudget>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    scope: { type: String, enum: BUDGET_SCOPES, required: true },
    group: { type: Schema.Types.ObjectId, ref: "Group", default: null },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    category: { type: String, enum: SPENDING_CATEGORIES, required: true },
    amountMinor: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false }
);

// One budget per category, per month, per scope. Partial indexes keep the two
// scopes independent: the same owner/month/category can exist once personally
// and once per group. scope/group consistency is enforced in the service.
budgetSchema.index(
  { owner: 1, month: 1, category: 1 },
  { unique: true, partialFilterExpression: { scope: "personal" } }
);
budgetSchema.index(
  { group: 1, month: 1, category: 1 },
  { unique: true, partialFilterExpression: { scope: "group" } }
);
// Summary/list scans.
budgetSchema.index({ scope: 1, group: 1, month: 1, category: 1 });
budgetSchema.index({ owner: 1, scope: 1, month: 1 });

export const Budget = model<IBudget>("Budget", budgetSchema);
export type BudgetDocument = HydratedDocument<IBudget>;

/**
 * Alert claim ledger. The unique natural key guarantees at-most-once
 * delivery per {budget scope key, month, category, level} even when two
 * scheduler runs race; claims are inserted BEFORE the notification is
 * delivered (mirrors the ReminderTrigger pattern).
 */
const budgetAlertLedgerSchema = new Schema<IBudgetAlertLedger>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    scope: { type: String, enum: BUDGET_SCOPES, required: true },
    group: { type: Schema.Types.ObjectId, ref: "Group", default: null },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    category: { type: String, enum: SPENDING_CATEGORIES, required: true },
    level: { type: String, enum: ALERT_LEVELS, required: true },
    budget: { type: Schema.Types.ObjectId, ref: "Budget", required: true },
  },
  { timestamps: true, versionKey: false }
);

budgetAlertLedgerSchema.index(
  { owner: 1, scope: 1, group: 1, month: 1, category: 1, level: 1 },
  { unique: true }
);

export const BudgetAlertLedger = model<IBudgetAlertLedger>("BudgetAlertLedger", budgetAlertLedgerSchema);
export type BudgetAlertLedgerDocument = HydratedDocument<IBudgetAlertLedger>;
