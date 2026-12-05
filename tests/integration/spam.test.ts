import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { addComment, createPost, deletePost } from "@/server/posts";
import { sendMessage, startConversation } from "@/server/messaging";
import { respondToConnectionRequest, sendConnectionRequest } from "@/server/social/graph";
import { listReports } from "@/server/moderation";
import {
  AUTO_REPORT_PREFIX, CONTENT_CAPS, SPAM_REPORT_THRESHOLD, accountTrust, contentHash, contentSignals, spamScore,
} from "@/server/security/spam";
import { RATE_RULES } from "@/server/security/rate-limit";
import { createUser, resetDb, withRecentTwoFactor, type TestUser } from "../helpers";
import { at } from "@/lib/invariant";

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });
const links = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/page-${i}`).join(" ");
const mentions = (n: number) => Array.from({ length: n }, (_, i) => `@someone${i}`).join(" ");

/** Test users are created today, so they start as new accounts; this ages one past the new-account period. */
async function established(u: TestUser) {
  await db.user.update({ where: { id: u.id }, data: { createdAt: new Date(Date.now() - 30 * 86_400_000) } });
  return u;
}

describe("account trust", () => {
  beforeEach(resetDb);

  it("limits new and unverified accounts, never staff", async () => {
    const fresh = await createUser();
    expect(await accountTrust(fresh)).toEqual({ limited: true, isNew: true, unverified: false });
    const old = await established(await createUser());
    expect((await accountTrust(old)).limited).toBe(false);
    const oldUnverified = await established(await createUser({ verified: false }));
    expect(await accountTrust(oldUnverified)).toEqual({ limited: true, isNew: false, unverified: true });
    const mod = await createUser({ role: "MODERATOR" });
    expect((await accountTrust(mod)).limited).toBe(false);
  });
});

describe("link and mention caps", () => {
  beforeEach(resetDb);

  it("caps links per post, tighter for new accounts, counting the attached link", async () => {
    const fresh = await createUser();
    const old = await established(await createUser());
    const max = CONTENT_CAPS.limited.links;
    await expect(createPost(fresh, post(`Read these ${links(max + 1)}`))).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("New and unverified accounts") });
    await expect(createPost(fresh, post(`Read these ${links(max)}`, { type: "LINK", linkUrl: "https://example.org/extra" }))).rejects.toMatchObject({ code: "VALIDATION" });
    await createPost(fresh, post(`Read these ${links(max)}`));
    await createPost(old, post(`Read these ${links(max + 1)}`));
    await expect(createPost(old, post(`Too many ${links(CONTENT_CAPS.established.links + 1)}`))).rejects.toMatchObject({ code: "VALIDATION" });
    // Repeating one link doesn't count twice.
    await createPost(fresh, post(`Same link https://example.com/a https://example.com/a https://example.com/a`));
  });

  it("caps mentions per post and comment", async () => {
    const fresh = await createUser();
    const old = await established(await createUser());
    const max = CONTENT_CAPS.limited.mentions;
    await expect(createPost(fresh, post(`Hi ${mentions(max + 1)}`))).rejects.toMatchObject({ code: "VALIDATION" });
    const host = await createPost(old, post(`Hi ${mentions(max + 1)}`));
    await expect(createPost(old, post(`Hi ${mentions(CONTENT_CAPS.established.mentions + 1)}`))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(addComment(fresh, { postId: host.id, body: `cc ${mentions(max + 1)}` })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(addComment(fresh, { postId: host.id, body: `see ${links(CONTENT_CAPS.limited.links + 1)}` })).rejects.toMatchObject({ code: "VALIDATION" });
    await addComment(fresh, { postId: host.id, body: `cc ${mentions(max)}` });
    expect(await db.comment.count()).toBe(1);
  });

  it("caps links in direct messages", async () => {
    const fresh = await createUser();
    const other = await createUser();
    const conv = await startConversation(fresh, other.id);
    await expect(sendMessage(fresh, conv, `Look ${links(CONTENT_CAPS.limited.links + 1)}`)).rejects.toMatchObject({ code: "VALIDATION" });
    await sendMessage(fresh, conv, `Look ${links(CONTENT_CAPS.limited.links)}`);
    expect(await db.message.count()).toBe(1);
  });
});

describe("daily budgets for limited accounts", () => {
  beforeEach(resetDb);

  it("limits posts per day for new accounts only", async () => {
    const fresh = await createUser();
    const old = await established(await createUser());
    const n = RATE_RULES.limitedPost.limit;
    for (let i = 0; i < n; i++) await createPost(fresh, post(`New member update number ${i}`));
    await expect(createPost(fresh, post("One update too many today"))).rejects.toMatchObject({ code: "RATE_LIMITED", message: expect.stringContaining("posts") });
    for (let i = 0; i <= n; i++) await createPost(old, post(`Established member update number ${i}`));
  });

  it("limits connection requests per day for new accounts", async () => {
    const fresh = await createUser();
    const n = RATE_RULES.limitedConnectionRequest.limit;
    for (let i = 0; i < n; i++) await sendConnectionRequest(fresh, (await createUser()).id);
    const target = await createUser();
    await expect(sendConnectionRequest(fresh, target.id)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const old = await established(await createUser());
    await sendConnectionRequest(old, target.id);
  });

  it("limits new conversations with non-connections, not with connections", async () => {
    const fresh = await createUser();
    const n = RATE_RULES.limitedConversation.limit;
    for (let i = 0; i < n; i++) await startConversation(fresh, (await createUser()).id);
    await expect(startConversation(fresh, (await createUser()).id)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const friend = await createUser();
    await sendConnectionRequest(friend, fresh.id);
    await respondToConnectionRequest(fresh, friend.id, true);
    await startConversation(fresh, friend.id);
  });

  it("limits messages per day for new accounts", async () => {
    const fresh = await createUser();
    const other = await createUser();
    const conv = await startConversation(fresh, other.id);
    const n = RATE_RULES.limitedMessage.limit;
    for (let i = 0; i < n; i++) await sendMessage(fresh, conv, `msg ${i}`);
    await expect(sendMessage(fresh, conv, "one more")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});

describe("duplicate posts", () => {
  beforeEach(resetDb);

  it("refuses the same post twice within the window, ignoring case and spacing", async () => {
    const author = await established(await createUser());
    const first = await createPost(author, post("Check out my brand new project launch"));
    await expect(createPost(author, post("  check out my   BRAND new project launch "))).rejects.toMatchObject({ code: "CONFLICT" });
    // Another author may say the same thing.
    await createPost(await createUser(), post("Check out my brand new project launch"));
    // Short texts are too common to compare.
    await createPost(author, post("Thanks!"));
    await createPost(author, post("Thanks!"));
    // Once the copy is older than the window (or deleted), it may be posted again.
    await db.post.update({ where: { id: first.id }, data: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
    const again = await createPost(author, post("Check out my brand new project launch"));
    await deletePost(author, again.id);
    await createPost(author, post("Check out my brand new project launch"));
  });

  it("hashes normalized text and skips short texts", () => {
    expect(contentHash("Hello   World, this is a post")).toBe(contentHash("hello world, this is a POST"));
    expect(contentHash("Hello world, this is a post")).not.toBe(contentHash("Hello world, this is another post"));
    expect(contentHash("ok")).toBeNull();
  });
});

describe("spam score and automatic reports", () => {
  beforeEach(resetDb);

  it("scores content signals, with account trust only weighing content that already scores", () => {
    const trusted = { limited: false, isNew: false, unverified: false };
    const fresh = { limited: true, isNew: true, unverified: false };
    expect(spamScore({ links: 0, mentions: 0, duplicates: 0, trust: fresh }).score).toBe(0);
    expect(spamScore({ links: 1, mentions: 0, duplicates: 0, trust: trusted }).score).toBe(1);
    expect(spamScore({ links: 1, mentions: 0, duplicates: 0, trust: fresh }).score).toBe(2);
    expect(spamScore({ links: 2, mentions: 5, duplicates: 0, trust: fresh }).score).toBeGreaterThanOrEqual(SPAM_REPORT_THRESHOLD);
    expect(spamScore({ links: 0, mentions: 0, duplicates: 2, trust: trusted }).score).toBeGreaterThanOrEqual(SPAM_REPORT_THRESHOLD);
    expect(contentSignals("@a1 @a1 @b2 https://x.test/1", ["https://x.test/2"])).toEqual({ links: 2, mentions: 2 });
  });

  it("files one automatic SPAM report for a suspicious post and leaves ordinary posts alone", async () => {
    const author = await established(await createUser());
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    await createPost(author, post("Just a normal update about my week"));
    expect(await db.report.count()).toBe(0);

    const spam = await createPost(author, post(`Buy now ${links(3)} ${mentions(5)}`));
    expect(spam.status).toBe("PUBLISHED"); // flagged, not hidden: a moderator decides
    const report = await db.report.findFirstOrThrow({ where: { targetType: "POST", targetId: spam.id } });
    expect(report).toMatchObject({ reporterId: null, automatic: true, reason: "SPAM", status: "OPEN" });
    expect(report.details).toMatch(new RegExp(`^${AUTO_REPORT_PREFIX}`));
    // Like a member's report, the automatic one keeps a copy of the post as evidence.
    expect(report.evidence).toMatchObject({ authorId: author.id, body: expect.stringContaining("Buy now") });
    expect(await db.auditLog.count({ where: { action: "report.auto_filed", entityId: report.id } })).toBe(1);
    expect((await listReports(mod)).map((r) => r.id)).toContain(report.id);
  });

  it("keeps one open automatic report per author, appending later hits to it", async () => {
    const author = await established(await createUser());
    const first = await createPost(author, post(`Buy now ${links(3)} ${mentions(5)}`));
    const second = await createPost(author, post(`Cheap deals ${links(3)} ${mentions(5)}`));
    const third = await createPost(author, post(`Last chance ${links(3)} ${mentions(5)}`));
    const reports = await db.report.findMany();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ targetType: "POST", targetId: first.id, automatic: true });
    expect(reports[0]?.details).toContain(second.id);
    expect(reports[0]?.details).toContain(third.id);
    // A member's report is never mistaken for an automatic one, even once its reporter is gone.
    const reporter = await createUser();
    await db.report.create({ data: { reporterId: reporter.id, targetType: "POST", targetId: first.id, reason: "SPAM", details: `${AUTO_REPORT_PREFIX} lookalike` } });
    await db.user.delete({ where: { id: reporter.id } });
    expect(await db.report.count({ where: { automatic: true } })).toBe(1);

    // Once moderators close it, the next hit opens a new report.
    await db.report.updateMany({ data: { status: "DISMISSED" } });
    await createPost(author, post(`Another offer ${links(3)} ${mentions(5)}`));
    expect(await db.report.count({ where: { automatic: true, status: "OPEN" } })).toBe(1);
  });

  it("counts an open report on the account against the author's posts too", async () => {
    const author = await established(await createUser());
    const text = "Hey, I have a great offer for you, reply to learn more";
    for (let i = 0; i < 3; i++) await sendMessage(author, await startConversation(author, (await createUser()).id), text);
    const spam = await createPost(author, post(`Buy now ${links(3)} ${mentions(5)}`));
    const reports = await db.report.findMany();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ targetType: "USER", targetId: author.id });
    expect(reports[0]?.details).toContain(spam.id);
  });

  it("flags the sender, not the private message, when the same text goes to many conversations", async () => {
    const sender = await established(await createUser());
    const text = "Hey, I have a great offer for you, reply to learn more";
    for (let i = 0; i < 3; i++) {
      const conv = await startConversation(sender, (await createUser()).id);
      await sendMessage(sender, conv, text);
    }
    const reports = await db.report.findMany();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ targetType: "USER", targetId: sender.id, reporterId: null, automatic: true, reason: "SPAM" });
    expect(at(reports, 0).details).not.toContain(text);
    expect(reports[0]?.evidence).toMatchObject({ authorId: sender.id });
    expect(JSON.stringify(at(reports, 0).evidence)).not.toContain(text);

    // A further copy doesn't open a second report while the first is open.
    const conv = await startConversation(sender, (await createUser()).id);
    await sendMessage(sender, conv, text);
    expect(await db.report.count()).toBe(1);
  });
});
