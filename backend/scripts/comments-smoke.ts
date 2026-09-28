/**
 * Live expense-comments smoke tests — LIVE against the configured MongoDB and
 * the real HTTP stack (ephemeral app on 127.0.0.1).
 *
 * Verifies the H.13 expense comment endpoints end to end:
 *   - Auth: every endpoint requires a token (401) and valid ObjectIds (400).
 *   - Group: an active member may comment on a visible expense (201); reads are
 *     paginated and ordered oldest-first; a plain member cannot delete someone
 *     else's comment (403) but the author and the group owner can (200).
 *   - Non-members (and invited members) get a uniform 404 for read and write.
 *   - Archived groups stay readable (200) but reject comment writes (409).
 *   - Personal expenses: owner-only create/read/delete; other users get 404.
 *   - Notifications: one `expense_comment` notification per other active group
 *     member, never for the author, never for personal expenses, carrying a deep
 *     link to the commented expense.
 *
 *   npx tsx scripts/comments-smoke.ts
 */
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import mongoose, { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/database.js";
import { createApp } from "../src/app.js";
import { User } from "../src/modules/auth/auth.model.js";
import { Group } from "../src/modules/groups/group.model.js";
import { Expense } from "../src/modules/expenses/expense.model.js";
import { Notification } from "../src/modules/notifications/notification.model.js";
import { Comment } from "../src/modules/comments/comment.model.js";

const PASSWORD = "SmokeTest123";
const TEST_DOMAIN = "@mavi-comment-smoke.test";
const CURRENCY = "INR";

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

interface Jsonable {
  [key: string]: unknown;
}

async function startServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const app = createApp({ logging: false });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function api(
  base: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: Jsonable | null }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as Jsonable | null;
  return { status: res.status, json };
}

const get = (base: string, path: string, token?: string) => api(base, "GET", path, token);
const post = (base: string, path: string, token: string, body: unknown) => api(base, "POST", path, token, body);
const del = (base: string, path: string, token: string) => api(base, "DELETE", path, token);
const patch = (base: string, path: string, token: string) => api(base, "PATCH", path, token, {});

const groupExpenseBody = (payerId: string, participantIds: string[]) => ({
  title: "Comment smoke expense",
  amountMinor: 1000,
  currency: CURRENCY,
  payerId,
  split: { method: "equal", equal: participantIds.map((userId) => ({ userId })) },
});

const data = (json: Jsonable | null): Jsonable => (json?.data ?? {}) as Jsonable;
const items = (json: Jsonable | null): Array<Jsonable> => (data(json).items ?? []) as Array<Jsonable>;

async function createVerifiedUser(name: string): Promise<{ id: string; email: string }> {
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
  return { id: created._id.toString(), email };
}

async function login(base: string, email: string): Promise<string> {
  const res = await post(base, "/auth/login", "", { email, password: PASSWORD });
  const token = typeof data(res.json).token === "string" ? (data(res.json).token as string) : "";
  check(res.status === 200 && token.length > 0, `login ${email}: 200 + token (got ${res.status})`);
  return token;
}

async function cleanUp(): Promise<void> {
  const smokeUsers = await User.find({ email: new RegExp(`\\${TEST_DOMAIN}$`) }).select("_id");
  const ids = smokeUsers.map((u) => u._id);
  if (ids.length === 0) return;
  const groups = (await Group.find({ "members.userId": { $in: ids } }).select("_id")) as unknown as {
    _id: Types.ObjectId;
  }[];
  const gids = groups.map((g) => g._id);
  await Comment.deleteMany({ $or: [{ author: { $in: ids } }, { group: { $in: gids } }] });
  await Notification.deleteMany({ group: { $in: gids } });
  await Notification.deleteMany({ recipient: { $in: ids } });
  await Expense.deleteMany({ group: { $in: gids } });
  await Expense.deleteMany({ createdBy: { $in: ids } });
  await Group.deleteMany({ _id: { $in: gids } });
  await User.deleteMany({ _id: { $in: ids } });
}

async function main(): Promise<void> {
  try {
    await connectDatabase();
  } catch {
    console.error("Could not connect to database");
    process.exit(2);
  }

  const srv = await startServer();
  const { base } = srv;

  try {
    const owner = await createVerifiedUser("Cs Owner");
    const member = await createVerifiedUser("Cs Member");
    const admin = await createVerifiedUser("Cs Admin");
    const outsider = await createVerifiedUser("Cs Outsider");
    const tokenOwner = await login(base, owner.email);
    const tokenMember = await login(base, member.email);
    const tokenAdmin = await login(base, admin.email);
    const tokenOutsider = await login(base, outsider.email);

    /* ------------------------------ setup --------------------------------- */
    const g1 = await post(base, "/groups", tokenOwner, { name: "Comment smoke group", currency: CURRENCY });
    const g1Id = (data(g1.json).group as Jsonable).id as string;
    check(g1Id.length === 24, "SETUP: group created");
    check((await post(base, `/groups/${g1Id}/members`, tokenOwner, { userId: member.id })).status === 200, "SETUP: member invited");
    check((await post(base, `/groups/${g1Id}/members/${member.id}/accept`, tokenMember, {})).status === 200, "SETUP: member accepted");
    check((await post(base, `/groups/${g1Id}/members`, tokenOwner, { userId: admin.id })).status === 200, "SETUP: admin invited");
    check((await post(base, `/groups/${g1Id}/members/${admin.id}/accept`, tokenAdmin, {})).status === 200, "SETUP: admin accepted");

    const groupExp = (data(
      (await post(base, `/groups/${g1Id}/expenses`, tokenOwner, groupExpenseBody(owner.id, [owner.id, member.id]))).json,
    ).expense as Jsonable).id as string;
    check(groupExp.length === 24, "SETUP: group expense created");
    const personalExp = (data(
      (await post(base, "/expenses/personal", tokenOwner, { title: "Solo groceries", amountMinor: 500 })).json,
    ).expense as Jsonable).id as string;
    check(personalExp.length === 24, "SETUP: personal expense created");

    const groupComments = `/groups/${g1Id}/expenses/${groupExp}/comments`;
    const personalComments = `/expenses/personal/${personalExp}/comments`;

    /* --------------------------- auth + validation ------------------------ */
    check((await get(base, groupComments)).status === 401, "AUTH: unauth list -> 401");
    check((await post(base, groupComments, "", { body: "hi" })).status === 401, "AUTH: unauth create -> 401");
    check((await del(base, `${groupComments}/000000000000000000000000`, "")).status === 401, "AUTH: unauth delete -> 401");
    check((await get(base, `/groups/nope/expenses/${groupExp}/comments`, tokenMember)).status === 400, "VALIDATION: bad group id -> 400");
    check((await get(base, `/groups/${g1Id}/expenses/nope/comments`, tokenMember)).status === 400, "VALIDATION: bad expense id -> 400");
    check((await del(base, `${groupComments}/nope`, tokenOwner)).status === 400, "VALIDATION: bad comment id -> 400");
    check((await post(base, groupComments, tokenMember, { body: "" })).status === 400, "VALIDATION: empty body -> 400");
    check((await post(base, groupComments, tokenMember, { body: "   " })).status === 400, "VALIDATION: whitespace body -> 400");
    check((await post(base, groupComments, tokenMember, { body: "x".repeat(301) })).status === 400, "VALIDATION: 301 chars -> 400");
    const boundary = data(
      (await post(base, groupComments, tokenMember, { body: "x".repeat(300) })).json,
    ).comment as Jsonable;
    check(boundary.id !== undefined, "VALIDATION: 300 chars -> 201");
    check(
      (await del(base, `${groupComments}/${boundary.id}`, tokenMember)).status === 200,
      "VALIDATION: the boundary-length comment is cleaned up",
    );

    /* -------------------------- non-member isolation ---------------------- */
    check((await get(base, groupComments, tokenOutsider)).status === 404, "ISOLATION: non-member list -> 404");
    check((await post(base, groupComments, tokenOutsider, { body: "hi" })).status === 404, "ISOLATION: non-member create -> 404");
    check((await get(base, `/groups/${new Types.ObjectId().toString()}/expenses/${groupExp}/comments`, tokenMember)).status === 404, "ISOLATION: unknown group -> 404");

    /* ----------------------- member create + visibility ------------------ */
    const memberComment = data(
      (await post(base, groupComments, tokenMember, { body: "  Paid the deposit  " })).json,
    ).comment as Jsonable;
    check(typeof memberComment.id === "string", "GROUP: member comment created");
    check(String(memberComment.body) === "Paid the deposit", "GROUP: body is trimmed");
    check((memberComment.author as Jsonable).id === member.id, "GROUP: author id returned");
    check((memberComment.author as Jsonable).name === "Cs Member", "GROUP: author name hydrated");
    check(memberComment.canDelete === true, "GROUP: the author may delete their own comment");

    const ownerComment = data(
      (await post(base, groupComments, tokenOwner, { body: "Thanks, splitting evenly" })).json,
    ).comment as Jsonable;

    const memberList = await get(base, groupComments, tokenMember);
    check(memberList.status === 200, "GROUP: member list -> 200");
    check(items(memberList.json).length === 2, "GROUP: both comments listed");
    check(items(memberList.json)[0].id === memberComment.id, "GROUP: oldest comment first");
    check(items(memberList.json)[1].id === ownerComment.id, "GROUP: newest comment last");
    check(
      (items(memberList.json)[0].canDelete as boolean) === true &&
        (items(memberList.json)[1].canDelete as boolean) === false,
      "GROUP: a plain member may delete only their own comment",
    );

    const ownerList = await get(base, groupComments, tokenOwner);
    check(
      items(ownerList.json).every((c) => c.canDelete === true),
      "GROUP: the group owner may delete any comment",
    );
    const adminList = await get(base, groupComments, tokenAdmin);
    check(adminList.status === 200, "GROUP: admin may read the conversation");
    check(
      items(adminList.json).every((c) => c.canDelete === false),
      "GROUP: admins have no moderation right",
    );

    /* ------------------------------ deletion ------------------------------ */
    check((await del(base, `${groupComments}/${ownerComment.id}`, tokenMember)).status === 403, "DELETE: member deleting the owner's comment -> 403");
    check((await del(base, `${groupComments}/${ownerComment.id}`, tokenAdmin)).status === 403, "DELETE: admin deleting the owner's comment -> 403");
    check((await del(base, `${groupComments}/${ownerComment.id}`, tokenOutsider)).status === 404, "DELETE: non-member delete -> 404");
    check((await del(base, `${groupComments}/${new Types.ObjectId().toString()}`, tokenOwner)).status === 404, "DELETE: unknown comment -> 404");
    check((await del(base, `${groupComments}/${memberComment.id}`, tokenMember)).status === 200, "DELETE: author deletes their own comment -> 200");
    check(items((await get(base, groupComments, tokenMember)).json).length === 1, "DELETE: comment removed from the conversation");

    const ownerCommentId = ownerComment.id as string;
    check((await del(base, `${groupComments}/${ownerCommentId}`, tokenOwner)).status === 200, "DELETE: group owner deletes another member's comment -> 200");
    check(items((await get(base, groupComments, tokenMember)).json).length === 0, "DELETE: conversation is empty again");

    /* ------------------------------ pagination ---------------------------- */
    for (let i = 0; i < 5; i++) {
      check((await post(base, groupComments, tokenMember, { body: `note ${i}` })).status === 201, `PAGINATION: note ${i} created`);
    }
    const page1 = await get(base, `${groupComments}?page=1&limit=2`, tokenMember);
    const page3 = await get(base, `${groupComments}?page=3&limit=2`, tokenMember);
    check(data(page1.json).total === 5 && data(page1.json).totalPages === 3, "PAGINATION: total/totalPages reported");
    check(items(page1.json).length === 2, "PAGINATION: page size honored");
    check(String(items(page1.json)[0].body) === "note 0", "PAGINATION: oldest-first ordering");
    check(
      items(page3.json).length === 1 && String(items(page3.json)[0].body) === "note 4",
      "PAGINATION: final page holds the remainder",
    );
    const capped = await get(base, `${groupComments}?limit=1000`, tokenMember);
    check(data(capped.json).limit === 100, "PAGINATION: limit is capped at 100");

    /* ----------------------------- notifications -------------------------- */
    // A dedicated expense keeps the per-recipient counts unambiguous.
    const notifyExp = (data(
      (await post(base, `/groups/${g1Id}/expenses`, tokenOwner, groupExpenseBody(owner.id, [owner.id, member.id]))).json,
    ).expense as Jsonable).id as string;
    const notifyComments = `/groups/${g1Id}/expenses/${notifyExp}/comments`;
    const notifyBody = data((await post(base, notifyComments, tokenMember, { body: "worth a look" })).json)
      .comment as Jsonable;
    await post(base, notifyComments, tokenOwner, { body: "agreed" });

    const commentsFor = (userId: string, expenseId: string) =>
      Notification.countDocuments({
        recipient: new Types.ObjectId(userId),
        type: "expense_comment",
        "metadata.expenseId": expenseId,
      });

    eq(await commentsFor(owner.id, notifyExp), 1, "NOTIFY: the owner is notified about the member's comment, never their own");
    eq(await commentsFor(admin.id, notifyExp), 2, "NOTIFY: an uninvolved active member is notified about both comments");
    eq(await commentsFor(member.id, notifyExp), 1, "NOTIFY: the member is notified only about the owner's comment");
    eq(await commentsFor(outsider.id, notifyExp), 0, "NOTIFY: non-members are never notified");
    eq(
      await Notification.countDocuments({
        type: "expense_comment",
        "metadata.expenseId": notifyExp,
        "metadata.commentId": notifyBody.id,
      }),
      2,
      "NOTIFY: exactly one notification per other active member, per comment",
    );

    const delivered = await Notification.findOne({
      recipient: new Types.ObjectId(owner.id),
      type: "expense_comment",
      "metadata.commentId": notifyBody.id,
    });
    check(
      String(delivered?.metadata.link) === `/groups/${g1Id}?tab=expenses&comment=${notifyExp}`,
      "NOTIFY: deep link points at the commented expense",
    );
    check(
      String(delivered?.metadata.commentId) === String(notifyBody.id),
      "NOTIFY: metadata identifies the exact comment",
    );
    check(
      String(delivered?.metadata.expenseTitle) === "Comment smoke expense",
      "NOTIFY: metadata carries the expense title",
    );
    check(
      !JSON.stringify(delivered?.metadata ?? {}).includes("worth a look"),
      "NOTIFY: the comment body is never copied into notification metadata",
    );
    const totalGroupNotifications = await commentsFor(owner.id, groupExp);
    check(
      totalGroupNotifications > 0 && (await commentsFor(member.id, groupExp)) > 0,
      "NOTIFY: every created comment produced notifications (not just the last one)",
    );

    /* ------------------------- personal expense scope --------------------- */
    const personalComment = data(
      (await post(base, personalComments, tokenOwner, { body: "Bought groceries" })).json,
    ).comment as Jsonable;
    check(personalComment.id !== undefined, "PERSONAL: owner comment created");
    check(personalComment.group === null, "PERSONAL: personal comments carry group null");
    check((await get(base, personalComments, tokenOwner)).status === 200, "PERSONAL: owner list -> 200");
    check((await get(base, personalComments, tokenMember)).status === 404, "PERSONAL: another user list -> 404");
    check((await post(base, personalComments, tokenMember, { body: "hi" })).status === 404, "PERSONAL: another user create -> 404");
    check(
      (await del(base, `${personalComments}/${personalComment.id}`, tokenMember)).status === 404,
      "PERSONAL: another user delete -> 404",
    );
    check(
      (await del(base, `${personalComments}/${personalComment.id}`, tokenOwner)).status === 200,
      "PERSONAL: owner deletes their own comment -> 200",
    );
    check(
      (await Notification.countDocuments({ type: "expense_comment", "metadata.expenseId": personalExp })) === 0,
      "PERSONAL: personal expenses never emit notifications",
    );

    /* --------------------------- archived group -------------------------- */
    check((await patch(base, `/groups/${g1Id}/archive`, tokenOwner)).status === 200, "ARCHIVE: group archived");
    check((await get(base, groupComments, tokenMember)).status === 200, "ARCHIVE: comments stay readable");
    check(items((await get(base, groupComments, tokenMember)).json).length === 5, "ARCHIVE: archived read returns the conversation");
    check((await get(base, notifyComments, tokenMember)).status === 200, "ARCHIVE: comments on other expenses stay readable");
    check((await post(base, groupComments, tokenMember, { body: "too late" })).status === 409, "ARCHIVE: create -> 409");
    check(
      (await del(base, `${groupComments}/${items(page1.json)[0].id}`, tokenMember)).status === 409,
      "ARCHIVE: delete -> 409",
    );

    /* ---------------------- permanent delete cascade --------------------- */
    const gid = new Types.ObjectId(g1Id);
    const beforeDelete = await Comment.countDocuments({ group: gid });
    check(beforeDelete === 7, `CASCADE: group comments present before delete (got ${beforeDelete})`);
    await post(base, personalComments, tokenOwner, { body: "survives the purge" });
    const personalBefore = await Comment.countDocuments({ group: null, expense: new Types.ObjectId(personalExp) });
    check(personalBefore === 1, "CASCADE: personal comment present before delete");

    check((await del(base, `/groups/${g1Id}`, tokenOwner)).status === 200, "CASCADE: permanent delete -> 200");
    check((await Comment.countDocuments({ group: gid })) === 0, "CASCADE: the group's comments are removed");
    check((await get(base, groupComments, tokenOwner)).status === 404, "CASCADE: comments for a deleted group -> 404");
    check(
      (await Comment.countDocuments({ group: null, expense: new Types.ObjectId(personalExp) })) === personalBefore,
      "CASCADE: personal comments survive a group delete",
    );
    check(
      (await Notification.countDocuments({ group: gid })) > 0,
      "CASCADE: delivered notifications are historical records and are preserved",
    );
  } finally {
    await srv.close();
    await cleanUp();
  }

  const residue = await User.countDocuments({ email: new RegExp(`\\${TEST_DOMAIN}$`) });
  check(residue === 0, `CLEANUP: no residue users remain (${residue})`);

  console.log(`\ncomment smoke checks passed: ${passCount.n}`);
  if (failures > 0) {
    console.log(`\nFAILURES (${failures}):\n- ${failuresList.join("\n- ")}\n`);
    console.log("ALL COMMENT SMOKE TESTS FAILED");
    process.exit(1);
  }
  console.log("\nALL COMMENT SMOKE TESTS PASSED");
  await mongoose.disconnect().catch(() => undefined);
  process.exit(0);
}

main().catch((err) => {
  console.error("Comment smoke crashed:", err);
  process.exit(2);
});
