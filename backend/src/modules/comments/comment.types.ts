/** Maximum length of a comment body, in characters. */
export const COMMENT_BODY_MAX_LENGTH = 300;

/**
 * Safe author projection for a comment. The name is resolved from the current
 * User record at serialization time (never snapshotted) and the email is
 * intentionally not exposed here — group membership already carries it.
 */
export interface PublicCommentAuthor {
  id: string;
  name: string;
}

/**
 * Safe, serialized comment. `canDelete` is computed server-side so the UI never
 * has to re-derive the rule: the comment author, plus the active group owner
 * for group expenses (personal: author only).
 */
export interface PublicComment {
  id: string;
  group: string | null;
  expense: string;
  author: PublicCommentAuthor;
  body: string;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
}
