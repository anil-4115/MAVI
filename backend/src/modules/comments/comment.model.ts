import { Schema, model, type HydratedDocument, type Types } from "mongoose";

/**
 * H.13 Expense comments.
 *
 * A comment always belongs to exactly one expense. `group` is denormalized from
 * the expense so a group's comments can be purged in one indexed delete during
 * a permanent group delete, and so group-scoped notification delivery needs no
 * extra join. `author` stores ONLY the user id: display names are resolved at
 * serialization time so a rename is reflected everywhere (approved decision).
 */
export interface IComment {
  /** Mirrors `Expense.group`; null for personal expenses. */
  group: Types.ObjectId | null;
  expense: Types.ObjectId;
  author: Types.ObjectId;
  body: string;
}

export type CommentDocument = HydratedDocument<IComment> & { createdAt: Date; updatedAt: Date };

const commentSchema = new Schema<IComment>(
  {
    group: { type: Schema.Types.ObjectId, ref: "Group", default: null },
    expense: { type: Schema.Types.ObjectId, ref: "Expense", required: true },
    author: { type: Schema.Types.ObjectId, ref: "User", required: true },
    body: { type: String, required: true, trim: true, minlength: 1, maxlength: 300 },
  },
  { timestamps: true, versionKey: false },
);

// Conversation reads are ordered oldest-first per expense, with _id as a stable
// tie-breaker for comments created inside the same millisecond.
commentSchema.index({ expense: 1, createdAt: 1, _id: 1 });
// Permanent group delete purges a group's comments with a single indexed delete.
commentSchema.index({ group: 1 });

export const Comment = model<IComment>("Comment", commentSchema);
