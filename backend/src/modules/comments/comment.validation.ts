import { ApiError } from "../../utils/ApiError.js";
import { COMMENT_BODY_MAX_LENGTH } from "./comment.types.js";

/** Fields the client may never set; they are derived from the route/actor. */
const REJECTED_FIELDS = ["author", "authorId", "group", "groupId", "expense", "expenseId", "id", "createdAt", "updatedAt"] as const;

export interface CreateCommentInput {
  body: string;
}

/**
 * Validate an untrusted comment payload. The body is trimmed (so whitespace-only
 * comments are rejected), must be a string, and is capped at
 * `COMMENT_BODY_MAX_LENGTH`. Multiline text and emoji are allowed; the value is
 * always rendered as plain text downstream.
 */
export function validateCreateComment(body: unknown): CreateCommentInput {
  const record = (body ?? {}) as Record<string, unknown>;

  for (const field of REJECTED_FIELDS) {
    if (record[field] !== undefined && record[field] !== null) {
      throw new ApiError(400, `A comment cannot set ${field}`);
    }
  }

  const raw = record.body;
  if (typeof raw !== "string") {
    throw new ApiError(400, "Comment body must be a string");
  }

  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > COMMENT_BODY_MAX_LENGTH) {
    throw new ApiError(400, `Comment must be between 1 and ${COMMENT_BODY_MAX_LENGTH} characters`);
  }

  return { body: trimmed };
}
