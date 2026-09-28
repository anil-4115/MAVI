/**
 * Phase 6 Expense comments self-test.
 *
 * Part 1 is pure/offline (body validation, schema index definitions, the
 * notification catalogue, and the deep-link builder). Part 2 connects to the
 * configured MongoDB and exercises the comment service directly (expense-gate
 * authorization, archived/voided behavior, deletion rights, author hydration,
 * notifications, personal expenses, and the group-delete cascade). The HTTP
 * surface is covered end to end by scripts/comments-smoke.ts.
 *
 *   npx tsx scripts/comments-selftest.ts
 */
import mongoose, { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/database.js";
import { User } from "../src/modules/auth/auth.model.js";
import { Group, type GroupDocument } from "../src/modules/groups/group.model.js";
import { Expense } from "../src/modules/expenses/expense.model.js";
import { Notification } from "../src/modules/notifications/notification.model.js";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/notification.types.js";
import { expenseCommentLink, onExpenseCommented } from "../src/modules/notifications/notification.events.js";
import { ApiError } from "../src/utils/ApiError.js";
import { Comment } from "../src/modules/comments/comment.model.js";
import { COMMENT_BODY_MAX_LENGTH } from "../src/modules/comments/comment.types.js";
import { validateCreateComment } from "../src/modules/comments/comment.validation.js";
import {
  createGroupComment,
  createPersonalComment,
  deleteGroupComment,
  deleteGroupCommentData,
  deletePersonalComment,
  listGroupComments,
  listPersonalComments,
} from "../src/modules/comments/comment.service.js";

const PASSWORD = "CommentSelf123";
const TEST_DOMAIN = "@mavi-comment-self.test";
const TEST_DOMAIN_RE = new RegExp(`\\${TEST_DOMAIN}$`);

let failures = 0;
const failuresList: string[] = [];
const passCount = { n: 0 };

const check = (condition: boolean, label: string): void => {
  if (condition) {
    passCount.n++;
  } else {
    failures++;
    failuresList.push(`FAIL: ${label}`);
  }
};

const eq = (actual: unknown, expected: unknown, label: string): void => {
  check(actual === expected, `${label} (expected ${String(expected)}, got ${String(actual)})`);
};

const expectError = async (
  fn: () => Promise<unknown>,
  status: number,
  label: string,
): Promise<void> => {
  try {
    await fn();
    check(false, `${label} (expected ApiError ${status}, but resolved)`);
  } catch (err) {
    check(
      err instanceof ApiError && err.statusCode === status,
      `${label} -> ApiError ${status} (got ${err instanceof ApiError ? `${err.statusCode}` : String(err)})`,
    );
  }
};

/* ========================================================================== */
/* Part 1 — pure/offline                                                      */
/* ========================================================================== */

/* ------------------------------ 1. validation ----------------------------- */
{
  eq(validateCreateComment({ body: "  Paid the hotel  " }).body, "Paid the hotel", "validate: body is trimmed");
  eq(validateCreateComment({ body: "line one\nline two" }).body, "line one\nline two", "validate: multiline preserved");
  eq(validateCreateComment({ body: "split the bill 🍜" }).body, "split the bill 🍜", "validate: emoji preserved");
  eq(
    validateCreateComment({ body: "x".repeat(COMMENT_BODY_MAX_LENGTH) }).body.length,
    COMMENT_BODY_MAX_LENGTH,
    "validate: exactly 300 characters accepted",
  );
  eq(COMMENT_BODY_MAX_LENGTH, 300, "validate: the documented cap is 300 characters");

  await expectError(async () => validateCreateComment({ body: "" }), 400, "validate: empty body -> 400");
  await expectError(async () => validateCreateComment({ body: "    " }), 400, "validate: whitespace-only body -> 400");
  await expectError(
    async () => validateCreateComment({ body: "x".repeat(COMMENT_BODY_MAX_LENGTH + 1) }),
    400,
    "validate: 301 characters -> 400",
  );
  await expectError(async () => validateCreateComment({ body: 42 }), 400, "validate: non-string body -> 400");
  await expectError(async () => validateCreateComment({}), 400, "validate: missing body -> 400");
  await expectError(async () => validateCreateComment({ body: "hi", author: "someone" }), 400, "validate: client-set author -> 400");
  await expectError(async () => validateCreateComment({ body: "hi", group: "g1" }), 400, "validate: client-set group -> 400");
  await expectError(async () => validateCreateComment({ body: "hi", expense: "e1" }), 400, "validate: client-set expense -> 400");
}

/* ------------------- 2. catalogues, links, and schema indexes -------------- */
{
  eq(NOTIFICATION_TYPES.length, 13, "catalogue: exactly 13 notification types");
  check((NOTIFICATION_TYPES as readonly string[]).includes("expense_comment"), "catalogue: expense_comment registered");

  eq(
    expenseCommentLink("g1", "e1"),
    "/groups/g1?tab=expenses&comment=e1",
    "link: group expenses tab with the commented expense targeted",
  );

  const uid = (id: string): { toString(): string } => ({ toString: () => id });
  const m = (id: string, role = "member", status = "active") => ({ userId: uid(id), role, status });
  const groupLike = {
    _id: uid("g1"),
    name: "Trip group",
    members: [m("a", "owner"), m("b"), m("c"), m("d", "member", "invited")],
  };
  const items = onExpenseCommented(groupLike, "b", { commentId: "c1", expenseId: "e1", expenseTitle: "Hotel" });
  eq(items.length, 2, "events: active members except the author");
  check(
    JSON.stringify(items.map((i) => i.recipientId).sort()) === JSON.stringify(["a", "c"]),
    "events: recipients are the other active members (invited excluded)",
  );
  check(
    items.every(
      (i) =>
        i.type === "expense_comment" &&
        i.groupId === "g1" &&
        i.actorId === "b" &&
        i.metadata.groupName === "Trip group" &&
        i.metadata.expenseId === "e1" &&
        i.metadata.commentId === "c1" &&
        i.metadata.link === "/groups/g1?tab=expenses&comment=e1",
    ),
    "events: type/group/actor/metadata set",
  );
  check(
    !JSON.stringify(items).includes("body"),
    "events: the comment body is never copied into notification metadata",
  );
  eq(
    onExpenseCommented(groupLike, "b", { commentId: "c2", expenseId: "e1", expenseTitle: "Hotel" }).length,
    2,
    "events: one event per comment (no ledger, no dedupe suppression)",
  );
  eq(
    onExpenseCommented({ _id: uid("g2"), name: "Solo", members: [m("a")] }, "a", {
      commentId: "c3",
      expenseId: "e2",
      expenseTitle: "Solo expense",
    }).length,
    0,
    "events: never notifies the author about their own comment",
  );

  const indexes = Comment.schema.indexes();
  const conversation = indexes.find(
    ([keys]) => JSON.stringify(Object.keys(keys)) === JSON.stringify(["expense", "createdAt", "_id"]),
  );
  check(conversation !== undefined, "schema: oldest-first conversation index declared");
  const purge = indexes.find(([keys]) => JSON.stringify(Object.keys(keys)) === JSON.stringify(["group"]));
  check(purge !== undefined, "schema: group purge index declared");
}

/* ========================================================================== */
/* Part 2 — live database (service level)                                     */
/* ========================================================================== */

const trackedExpenseIds: Types.ObjectId[] = [];

async function createTestUser(name: string): Promise<string> {
  const email = `${name.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${TEST_DOMAIN}`;
  const created = await User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    emailVerified: true,
    verificationTokenHash: null,
    verificationTokenExpiresAt: null,
    verificationEmailSentAt: null,
    verifiedTokenHashes: [],
  });
  return created._id.toString();
}

const makeExpense = async (opts: {
  group?: string | null;
  createdBy: string;
  title?: string;
  voided?: boolean;
}): Promise<string> => {
  const doc = await Expense.create({
    group: opts.group ? new Types.ObjectId(opts.group) : null,
    createdBy: new Types.ObjectId(opts.createdBy),
    title: opts.title ?? "Comment selftest expense",
    amountMinor: 1000,
    currency: "INR",
    expenseDate: new Date(),
    payerId: new Types.ObjectId(opts.createdBy),
    splitMethod: "equal",
    splitInput: null,
    participantShares: [{ userId: new Types.ObjectId(opts.createdBy), amountMinor: 1000 }],
    attachment: null,
    voided: opts.voided ?? false,
    voidedAt: null,
    voidedBy: null,
  });
  trackedExpenseIds.push(doc._id);
  return doc._id.toString();
};

const commentCount = (expenseId: string): Promise<number> =>
  Comment.countDocuments({ expense: new Types.ObjectId(expenseId) });

const commentNotifications = (recipientId: string, expenseId: string): Promise<number> =>
  Notification.countDocuments({
    recipient: new Types.ObjectId(recipientId),
    type: "expense_comment",
    "metadata.expenseId": expenseId,
  });

async function cleanUp(): Promise<void> {
  const users = await User.find({ email: TEST_DOMAIN_RE }).select("_id");
  const ids = users.map((u) => u._id);
  const groups = (await Group.find({ "members.userId": { $in: ids } }).select("_id")) as unknown as {
    _id: Types.ObjectId;
  }[];
  const gids = groups.map((g) => g._id);

  await Comment.deleteMany({
    $or: [{ author: { $in: ids } }, { group: { $in: gids } }, { expense: { $in: trackedExpenseIds } }],
  });
  await Notification.deleteMany({ $or: [{ recipient: { $in: ids } }, { group: { $in: gids } }] });
  await Expense.deleteMany({
    $or: [{ createdBy: { $in: ids } }, { group: { $in: gids } }, { _id: { $in: trackedExpenseIds } }],
  });
  await Group.deleteMany({ $or: [{ _id: { $in: gids } }, { createdBy: { $in: ids } }] });
  await User.deleteMany({ _id: { $in: ids } });
}

async function runPart2(): Promise<void> {
  await connectDatabase();

  try {
    const owner = await createTestUser("Comment Owner");
    const member = await createTestUser("Comment Member");
    const admin = await createTestUser("Comment Admin");
    const outsider = await createTestUser("Comment Outsider");
    const invitee = await createTestUser("Comment Invitee");
    const ownerOid = new Types.ObjectId(owner);

    const g1 = (await Group.create({
      name: "Comment selftest group",
      currency: "INR",
      createdBy: ownerOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: new Types.ObjectId(member), role: "member", status: "active", joinedAt: new Date() },
        { userId: new Types.ObjectId(admin), role: "admin", status: "active", joinedAt: new Date() },
        { userId: new Types.ObjectId(invitee), role: "member", status: "invited", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g1Id = g1._id.toString();

    const g2 = (await Group.create({
      name: "Comment selftest archived group",
      currency: "INR",
      createdBy: ownerOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: new Types.ObjectId(member), role: "member", status: "active", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g2Id = g2._id.toString();

    const groupExp = await makeExpense({ group: g1Id, createdBy: owner, title: "Hotel booking" });
    const personalExp = await makeExpense({ group: null, createdBy: owner, title: "Solo groceries" });
    const otherPersonalExp = await makeExpense({ group: null, createdBy: member });

    /* ------------------------ DB-1. group read + create ------------------- */
    const empty = await listGroupComments(g1Id, groupExp, member, 1, 20, 0);
    eq(empty.total, 0, "DB1: a fresh expense has no comments");
    eq(empty.items.length, 0, "DB1: empty list returns no items");
    eq(empty.totalPages, 0, "DB1: totalPages is 0 for an empty list");

    const first = await createGroupComment(g1Id, groupExp, member, "  Paid the hotel deposit  ");
    eq(first.body, "Paid the hotel deposit", "DB1: body stored trimmed");
    eq(first.author.id, member, "DB1: author id recorded");
    eq(first.author.name, "Comment Member", "DB1: author name hydrated from the current user record");
    eq(first.group, g1Id, "DB1: group mirrored onto the comment");
    eq(first.expense, groupExp, "DB1: comment is bound to the expense");
    eq(first.canDelete, true, "DB1: the author can delete their own comment");

    const second = await createGroupComment(g1Id, groupExp, owner, "Thanks, splitting evenly");
    const list = await listGroupComments(g1Id, groupExp, member, 1, 20, 0);
    eq(list.total, 2, "DB1: both comments listed");
    eq(list.items[0].id, first.id, "DB1: oldest comment first");
    eq(list.items[1].id, second.id, "DB1: newest comment last");
    eq(list.items[0].canDelete, true, "DB1: own comment is deletable for the member");
    eq(list.items[1].canDelete, false, "DB1: a plain member cannot delete the owner's comment");

    const ownerView = await listGroupComments(g1Id, groupExp, owner, 1, 20, 0);
    eq(ownerView.total, 2, "DB1: the owner reads the same conversation");
    check(
      ownerView.items.every((c) => c.canDelete),
      "DB1: the group owner may delete any comment, including another member's",
    );

    const adminView = await listGroupComments(g1Id, groupExp, admin, 1, 20, 0);
    eq(
      adminView.items.every((c) => c.canDelete === false),
      true,
      "DB1: admins have no moderation right on comments",
    );
    eq(adminView.total, 2, "DB1: admins may read the conversation");

    /* --------------------- DB-2. authorization matrix -------------------- */
    await expectError(() => listGroupComments(g1Id, groupExp, outsider, 1, 20, 0), 404, "DB2: non-member list -> 404");
    await expectError(() => createGroupComment(g1Id, groupExp, outsider, "hello"), 404, "DB2: non-member create -> 404");
    await expectError(() => listGroupComments(g1Id, groupExp, invitee, 1, 20, 0), 404, "DB2: invited member list -> 404");
    await expectError(() => createGroupComment(g1Id, groupExp, invitee, "hello"), 404, "DB2: invited member create -> 404");
    await expectError(
      () => listGroupComments(g1Id, new Types.ObjectId().toString(), member, 1, 20, 0),
      404,
      "DB2: unknown expense -> 404",
    );
    const g2Exp = await makeExpense({ group: g2Id, createdBy: owner });
    await expectError(
      () => listGroupComments(g1Id, g2Exp, member, 1, 20, 0),
      404,
      "DB2: another group's expense is not reachable through this group",
    );
    await expectError(
      () => listGroupComments(g1Id, personalExp, member, 1, 20, 0),
      404,
      "DB2: a personal expense is not reachable through a group",
    );

    /* -------------------- DB-3. notifications on create ------------------ */
    // A dedicated expense so recipient counts are unambiguous: exactly one
    // comment is authored by the member.
    const notifyExp = await makeExpense({ group: g1Id, createdBy: owner, title: "Notify expense" });
    const notifyComment = await createGroupComment(g1Id, notifyExp, member, "worth a look");
    eq(await commentNotifications(member, notifyExp), 0, "DB3: the author is never notified");
    eq(await commentNotifications(owner, notifyExp), 1, "DB3: the owner was notified about the member's comment");
    eq(await commentNotifications(admin, notifyExp), 1, "DB3: the admin was notified about the member's comment");
    eq(await commentNotifications(invitee, notifyExp), 0, "DB3: invited (non-active) members are not notified");
    eq(await commentNotifications(outsider, notifyExp), 0, "DB3: non-members are not notified");
    eq(
      await Notification.countDocuments({ type: "expense_comment", "metadata.expenseId": notifyExp, "metadata.commentId": notifyComment.id }),
      2,
      "DB3: exactly one notification per other active member",
    );
    const solo = await makeExpense({ group: g1Id, createdBy: owner, title: "Solo notify expense" });
    await createGroupComment(g1Id, solo, owner, "talking to myself");
    eq(await commentNotifications(owner, solo), 0, "DB3: an author is never notified about their own comment");
    eq(await commentNotifications(member, solo), 1, "DB3: the owner's comment notifies the other active members");

    const delivered = await Notification.findOne({
      recipient: ownerOid,
      type: "expense_comment",
      "metadata.commentId": notifyComment.id,
    });
    eq(
      delivered?.metadata.link,
      `/groups/${g1Id}?tab=expenses&comment=${notifyExp}`,
      "DB3: deep link points at the commented expense",
    );
    eq(delivered?.metadata.expenseTitle, "Notify expense", "DB3: metadata carries the expense title");
    eq(delivered?.group.toString(), g1Id, "DB3: notification is scoped to the real group");

    /* -------------------- DB-4. archived group behavior ------------------- */
    const archivedExp = await makeExpense({ group: g2Id, createdBy: owner });
    const archivedComment = await createGroupComment(g2Id, archivedExp, owner, "before archiving");
    g2.archived = true;
    await g2.save();

    const archivedRead = await listGroupComments(g2Id, archivedExp, member, 1, 20, 0);
    eq(archivedRead.total, 1, "DB4: archived groups stay readable");
    await expectError(
      () => createGroupComment(g2Id, archivedExp, member, "too late"),
      409,
      "DB4: archived create -> 409",
    );
    await expectError(
      () => deleteGroupComment(g2Id, archivedExp, archivedComment.id, owner),
      409,
      "DB4: archived delete -> 409",
    );
    eq(await commentCount(archivedExp), 1, "DB4: the rejected write left the comment untouched");
    g2.archived = false;
    await g2.save();

    /* ---------------------- DB-5. voided expenses ------------------------ */
    const voidedExp = await makeExpense({ group: g1Id, createdBy: owner, voided: true });
    await expectError(() => listGroupComments(g1Id, voidedExp, member, 1, 20, 0), 404, "DB5: voided expense comments -> 404");
    await expectError(() => createGroupComment(g1Id, voidedExp, member, "hi"), 404, "DB5: voided expense create -> 404");
    eq(await commentCount(voidedExp), 0, "DB5: nothing is written for a voided expense");

    /* ---------------------- DB-6. deletion rights ------------------------ */
    const ownerComment = await createGroupComment(g1Id, groupExp, owner, "owner note");
    await deleteGroupComment(g1Id, groupExp, ownerComment.id, owner);
    eq(await commentCount(groupExp), 2, "DB6: the author deleted their own comment");

    const byOwnerOnMember = first;
    await deleteGroupComment(g1Id, groupExp, byOwnerOnMember.id, owner);
    eq(await commentCount(groupExp), 1, "DB6: the group owner deleted another member's comment");

    const remaining = await listGroupComments(g1Id, groupExp, member, 1, 20, 0);
    await expectError(
      () => deleteGroupComment(g1Id, groupExp, remaining.items[0].id, member),
      403,
      "DB6: a plain member cannot delete the owner's comment",
    );
    await expectError(
      () => deleteGroupComment(g1Id, groupExp, remaining.items[0].id, admin),
      403,
      "DB6: an admin cannot delete the owner's comment",
    );
    await expectError(
      () => deleteGroupComment(g1Id, groupExp, new Types.ObjectId().toString(), owner),
      404,
      "DB6: unknown comment -> 404",
    );
    await expectError(
      () => deleteGroupComment(g1Id, groupExp, remaining.items[0].id, outsider),
      404,
      "DB6: non-member delete -> 404 (no existence leak)",
    );

    /* --------------- DB-7. author hydration follows the user -------------- */
    const renameExp = await makeExpense({ group: g1Id, createdBy: owner, title: "Rename expense" });
    const memberComment = await createGroupComment(g1Id, renameExp, member, "original name check");
    eq(memberComment.author.name, "Comment Member", "DB7: the author's name is hydrated, not snapshotted");

    await User.updateOne({ _id: new Types.ObjectId(member) }, { $set: { name: "Renamed Member" } });
    const renamed = await listGroupComments(g1Id, renameExp, owner, 1, 20, 0);
    eq(
      renamed.items.find((c) => c.id === memberComment.id)?.author.name,
      "Renamed Member",
      "DB7: a rename is reflected immediately (no snapshot)",
    );

    await User.deleteOne({ _id: new Types.ObjectId(member) });
    const orphaned = await listGroupComments(g1Id, renameExp, owner, 1, 20, 0);
    eq(
      orphaned.items.find((c) => c.id === memberComment.id)?.author.name,
      "Unknown",
      "DB7: a deleted author degrades to 'Unknown' instead of failing",
    );
    eq(orphaned.total, 1, "DB7: a deleted author's comment is still readable");
    check(
      (orphaned.items.find((c) => c.id === memberComment.id)?.canDelete as boolean) === true,
      "DB7: the group owner may still moderate a comment whose author is gone",
    );

    /* ----------------- DB-8. removed member loses access ----------------- */
    const g3 = (await Group.create({
      name: "Comment selftest removal group",
      currency: "INR",
      createdBy: ownerOid,
      members: [
        { userId: ownerOid, role: "owner", status: "active", joinedAt: new Date() },
        { userId: new Types.ObjectId(outsider), role: "member", status: "active", joinedAt: new Date() },
      ],
    })) as unknown as GroupDocument;
    const g3Id = g3._id.toString();
    const g3Exp = await makeExpense({ group: g3Id, createdBy: owner });
    await createGroupComment(g3Id, g3Exp, outsider, "leaving soon");

    const removedIndex = g3.members.findIndex((m) => m.userId.toString() === outsider);
    check(removedIndex >= 0, "DB8: removable member is present before removal");
    g3.members.splice(removedIndex, 1);
    await g3.save();

    await expectError(() => listGroupComments(g3Id, g3Exp, outsider, 1, 20, 0), 404, "DB8: removed member loses access");
    await expectError(
      () => createGroupComment(g3Id, g3Exp, outsider, "still here?"),
      404,
      "DB8: removed member cannot comment",
    );
    eq(await commentCount(g3Exp), 1, "DB8: the removed member's comment is retained, not deleted");

    /* ---------------------- DB-9. personal expenses ---------------------- */
    const personalList = await listPersonalComments(owner, personalExp, 1, 20, 0);
    eq(personalList.total, 0, "DB9: personal expense starts empty");

    const personalComment = await createPersonalComment(owner, personalExp, "Bought groceries");
    eq(personalComment.body, "Bought groceries", "DB9: personal comment created");
    eq(personalComment.group, null, "DB9: personal comments carry group null");
    eq(personalComment.canDelete, true, "DB9: the owner can delete their own personal comment");
    eq(await commentNotifications(admin, personalExp), 0, "DB9: personal comments never notify anyone");
    eq(
      await Notification.countDocuments({ type: "expense_comment", "metadata.expenseId": personalExp }),
      0,
      "DB9: no expense_comment notification is emitted for a personal expense",
    );

    const personalRead = await listPersonalComments(owner, personalExp, 1, 20, 0);
    eq(personalRead.total, 1, "DB9: personal comment listed");
    await expectError(
      () => listPersonalComments(admin, personalExp, 1, 20, 0),
      404,
      "DB9: another user cannot read a personal expense's comments",
    );
    await expectError(
      () => createPersonalComment(admin, personalExp, "hi"),
      404,
      "DB9: another user cannot comment on a personal expense",
    );
    await expectError(
      () => deletePersonalComment(admin, personalExp, personalComment.id),
      404,
      "DB9: another user cannot delete a personal comment",
    );
    await expectError(
      () => listPersonalComments(owner, otherPersonalExp, 1, 20, 0),
      404,
      "DB9: a foreign personal expense -> 404",
    );

    await deletePersonalComment(owner, personalExp, personalComment.id);
    eq(await commentCount(personalExp), 0, "DB9: personal comment deleted by its author");

    /* ------------------------- DB-10. pagination ------------------------- */
    const pagedExp = await makeExpense({ group: g1Id, createdBy: owner });
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      created.push((await createGroupComment(g1Id, pagedExp, owner, `note ${i}`)).id);
    }
    const page1 = await listGroupComments(g1Id, pagedExp, owner, 1, 2, 0);
    const page2 = await listGroupComments(g1Id, pagedExp, owner, 2, 2, 2);
    const page3 = await listGroupComments(g1Id, pagedExp, owner, 3, 2, 4);
    eq(page1.total, 5, "DB10: total is the full comment count");
    eq(page1.totalPages, 3, "DB10: totalPages computed from the page size");
    eq(page1.items.map((c) => c.id).join(","), created.slice(0, 2).join(","), "DB10: page 1 is the first two comments");
    eq(page2.items.map((c) => c.id).join(","), created.slice(2, 4).join(","), "DB10: page 2 continues in order");
    eq(page3.items.length, 1, "DB10: last page holds the remainder");
    eq(page3.items[0].id, created[4], "DB10: oldest-first ordering is stable across pages");

    /* ---------------------- DB-11. group delete cascade ------------------ */
    const cascadeBefore = await Comment.countDocuments({ group: new Types.ObjectId(g1Id) });
    check(cascadeBefore > 0, "DB11: group comments exist before the purge");
    const personalBefore = await Comment.countDocuments({ group: null, expense: new Types.ObjectId(personalExp) });
    eq(personalBefore, 0, "DB11: personal comment fixture already cleaned up");

    await createPersonalComment(owner, personalExp, "keep me");
    const personalKeep = await commentCount(personalExp);

    const g3CommentsBefore = await Comment.countDocuments({ group: new Types.ObjectId(g3Id) });
    check(g3CommentsBefore === 1, "DB11: second group has a comment to purge");
    const otherGroupSurvivor = await commentCount(groupExp);
    check(otherGroupSurvivor > 0, "DB11: comments in other groups exist");

    await deleteGroupCommentData(g1Id);
    eq(await Comment.countDocuments({ group: new Types.ObjectId(g1Id) }), 0, "DB11: the purged group's comments are removed");
    eq(await commentCount(personalExp), personalKeep, "DB11: personal comments survive a group purge");
    eq(await commentCount(g3Exp), 1, "DB11: comments in other groups are untouched");

    /* ------------------- DB-12. a comment on a voided expense ------------- */
    const voidedKeeps = await makeExpense({ group: g1Id, createdBy: owner, voided: true });
    await Comment.create({
      group: new Types.ObjectId(g1Id),
      expense: new Types.ObjectId(voidedKeeps),
      author: ownerOid,
      body: "written before the void",
    });
    eq(await commentCount(voidedKeeps), 1, "DB12: a voided expense keeps its stored comments");
    await deleteGroupCommentData(g1Id);
    eq(await commentCount(voidedKeeps), 0, "DB12: those comments go only with the permanent group delete");
  } finally {
    await cleanUp();
    await mongoose.disconnect().catch(() => undefined);
  }
}

/* --------------------------------- runner --------------------------------- */

(async () => {
  try {
    await runPart2();
  } catch (err) {
    failures++;
    failuresList.push(`FAIL: unhandled error in database phase: ${err instanceof Error ? err.message : String(err)}`);
    await mongoose.disconnect().catch(() => undefined);
  }

  console.log("PASS=" + passCount.n + " FAIL=" + failures);
  if (failures > 0) {
    failuresList.forEach((f) => console.log(f));
    process.exit(1);
  }
})();
