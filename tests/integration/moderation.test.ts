import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createProject } from "@/server/projects";
import { createOpportunity } from "@/server/opportunities";
import { addComment, createPost } from "@/server/posts";
import { blockUser } from "@/server/social/graph";
import { fileReport } from "@/server/moderation";
import type { ReportTarget } from "@/generated/prisma/enums";
import type { Actor } from "@/server/auth/types";
import { createUser, resetDb } from "../helpers";

const projectInput = (slug: string) => ({
  name: `Project ${slug}`,
  slug,
  summary: "An AI assistant that helps students study better.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
});

const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for our study assistant",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: ["Education"],
  publish: true,
  ...extra,
});

const report = (actor: Actor, targetType: ReportTarget, targetId: string) => fileReport(actor, { targetType, targetId, reason: "SPAM" });

/** The rejection for a hidden target must be indistinguishable from one for a missing id. */
async function expectLooksMissing(actor: Actor, type: ReportTarget, id: string) {
  const hidden = await report(actor, type, id).catch((e: Error & { code?: string }) => e);
  const missing = await report(actor, type, "does-not-exist").catch((e: Error & { code?: string }) => e);
  expect(hidden).toBeInstanceOf(Error);
  expect(hidden).toMatchObject({ code: "NOT_FOUND", message: (missing as Error).message });
  expect((hidden as Error).constructor).toBe((missing as Error).constructor);
}

describe("SEC-19: reports don't confirm hidden entities", () => {
  beforeEach(resetDb);

  it("treats a private project and its content like ids that don't exist", async () => {
    const owner = await createUser();
    const outsider = await createUser();
    const mod = await createUser({ role: "MODERATOR" });
    const p = await createProject(owner, projectInput("secret-lab"));
    const post = await createPost(owner, { actingAs: `project:${p.id}`, type: "TEXT" as const, body: "Project news", imageKeys: [] });
    const comment = await addComment(owner, { postId: post.id, body: "First!" });
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`));
    await db.project.update({ where: { id: p.id }, data: { visibility: "PRIVATE" } });

    await expectLooksMissing(outsider, "PROJECT", p.id);
    await expectLooksMissing(outsider, "POST", post.id);
    await expectLooksMissing(outsider, "COMMENT", comment.id);
    await expectLooksMissing(outsider, "OPPORTUNITY", opp.id);
    expect(await db.report.count()).toBe(0);

    // Those who can see it can still report it.
    await expect(report(owner, "PROJECT", p.id)).resolves.toMatchObject({ targetId: p.id });
    await expect(report(mod, "POST", post.id)).resolves.toMatchObject({ targetId: post.id });
  });

  it("hides removed posts, draft opportunities and inactive users", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const suspended = await createUser();
    const post = await createPost(author, { actingAs: "user", type: "TEXT" as const, body: "spammy", imageKeys: [] });
    await db.post.update({ where: { id: post.id }, data: { status: "REMOVED" } });
    const draft = await createOpportunity(author, oppInput("user", { publish: false }));
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });

    await expectLooksMissing(reporter, "POST", post.id);
    await expectLooksMissing(reporter, "OPPORTUNITY", draft.id);
    await expectLooksMissing(reporter, "USER", suspended.id);
    expect(await db.report.count()).toBe(0);
  });

  it("still lets a member block someone and then report them", async () => {
    const harasser = await createUser();
    const victim = await createUser();
    const post = await createPost(harasser, { actingAs: "user", type: "TEXT" as const, body: "rude", imageKeys: [] });
    await blockUser(victim, harasser.id);
    await expect(report(victim, "USER", harasser.id)).resolves.toMatchObject({ targetId: harasser.id });
    await expect(report(victim, "POST", post.id)).resolves.toMatchObject({ targetId: post.id });
  });
});
