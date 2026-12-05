import "server-only";
import type { OpportunityTagKind, ProjectTagKind, TagCategory, UserTagKind } from "@/generated/prisma/enums";
import { Prisma } from "@/generated/prisma/client";
import { tagDisplayName, tagSlug } from "@/lib/tags";
import { db, type Tx } from "./db";
import { logger } from "./logger";

const TECH = new Set([
  "python", "java", "csharp", "cpp", "javascript", "typescript", "react", "next-js", "node-js", "go", "rust",
  "postgresql", "kubernetes", "docker", "aws", "flutter", "swift", "kotlin", "vue", "angular", "django", "rails",
  "php", "unity", "unreal", "tensorflow", "pytorch", "solidity", "graphql", "tailwind", "figma",
]);
const ROLE = new Set(["frontend", "backend", "fullstack", "devops", "ui-ux", "design", "product-management", "data-science"]);

function guessCategory(slug: string): TagCategory {
  if (TECH.has(slug)) return "TECHNOLOGY";
  if (ROLE.has(slug)) return "ROLE";
  return "OTHER";
}

export type TagRef = { id: string; slug: string; name: string };

/** Normalizes names to slugs and returns tag rows, creating missing tags. */
export async function upsertTags(names: string[], tx: Tx = db): Promise<TagRef[]> {
  const bySlug = new Map<string, string>();
  for (const n of names) {
    const slug = tagSlug(n);
    if (slug && !bySlug.has(slug)) bySlug.set(slug, tagDisplayName(n));
  }
  if (bySlug.size === 0) return [];
  const slugs = [...bySlug.keys()];
  const existing = await tx.tag.findMany({ where: { slug: { in: slugs } }, select: { id: true, slug: true, name: true } });
  const have = new Set(existing.map((t) => t.slug));
  const missing = slugs.filter((s) => !have.has(s));
  if (missing.length) {
    await tx.tag.createMany({
      data: missing.flatMap((slug) => {
        const name = bySlug.get(slug);
        return name === undefined ? [] : [{ slug, name, category: guessCategory(slug) }];
      }),
      skipDuplicates: true,
    });
  }
  const all = await tx.tag.findMany({ where: { slug: { in: slugs } }, select: { id: true, slug: true, name: true } });
  // Keep the caller's order.
  return slugs.flatMap((s) => all.find((t) => t.slug === s) ?? []);
}

/**
 * `Tag.usageCount` is the number of links to the tag (`UserTag`, `ProjectTag`, `OrganizationTag`,
 * `OpportunityTag` and `PostTag` rows). The `set*Tags` functions record which links they actually
 * added and removed in a `TagUsageChanges`, and the caller applies it once its transaction has
 * committed: the hot transaction never locks a popular tag's row, and only the changed tags are
 * touched. A change lost on the way (a crash between the commit and `apply`, a failed `apply`, or
 * links removed by a cascade such as account deletion) is repaired by `reconcileTagUsage`.
 */
export class TagUsageChanges {
  private readonly deltas = new Map<string, number>();

  add(tagIds: string[], by: 1 | -1) {
    for (const id of tagIds) this.deltas.set(id, (this.deltas.get(id) ?? 0) + by);
  }

  /** Net change per tag id, without the tags whose additions and removals cancel out. */
  pending(): Map<string, number> {
    return new Map([...this.deltas].filter(([, d]) => d !== 0));
  }

  /**
   * Applies the changes in one short statement of its own. Call it after the transaction that changed
   * the links has committed (never inside it). Clears the changes, so a second call is a no-op. Never
   * throws: the links are already committed, and a lost change is repaired by `reconcileTagUsage`.
   */
  async apply() {
    const changes = this.pending();
    this.deltas.clear();
    if (changes.size === 0) return;
    const ids = [...changes.keys()];
    const deltas = [...changes.values()];
    try {
      // The rows are locked in id order, so two concurrent applies on overlapping tags never deadlock.
      // `before` is read under that lock, so it is the value this update starts from.
      const clamped = await db.$queryRaw<{ id: string; before: number; delta: number }[]>`
        WITH d AS (SELECT * FROM unnest(${ids}::text[], ${deltas}::int[]) AS d(id, delta)),
        locked AS MATERIALIZED (SELECT id, "usageCount" AS before FROM "Tag" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR NO KEY UPDATE),
        updated AS (
          UPDATE "Tag" t SET "usageCount" = GREATEST(0, t."usageCount" + d.delta)
          FROM d JOIN locked l ON l.id = d.id
          WHERE t.id = d.id
          RETURNING t.id, l.before, d.delta
        )
        SELECT id, before, delta FROM updated WHERE before + delta < 0`;
      // A count that would go negative means it had already drifted: the reconciliation will fix it.
      if (clamped.length > 0) logger.warn("tags.usage_clamped", { tags: clamped });
    } catch (err) {
      logger.error("tags.usage_update_failed", { err, tags: ids.length });
    }
  }
}

type TagLink = {
  table: "UserTag" | "ProjectTag" | "OrganizationTag" | "OpportunityTag" | "PostTag";
  ownerColumn: "userId" | "projectId" | "organizationId" | "opportunityId" | "postId";
  ownerId: string;
  /** The link's `kind` column and its enum type, for the tables that have one. */
  kind?: { enumType: "UserTagKind" | "ProjectTagKind" | "OpportunityTagKind"; value: string };
};

/**
 * Makes the owner's links (of `kind`, if given) exactly the tags named, touching only the links that
 * change, and records the links it really removed and added (`RETURNING`), so the usage deltas stay
 * exact when two requests rewrite the same owner's tags at once.
 */
async function replaceTagLinks(link: TagLink, names: string[], tx: Tx, usage: TagUsageChanges) {
  const tagIds = (await upsertTags(names, tx)).map((t) => t.id);
  const table = Prisma.raw(`"${link.table}"`);
  const owner = Prisma.raw(`"${link.ownerColumn}"`);
  const kind = link.kind ? Prisma.sql`${link.kind.value}::${Prisma.raw(`"${link.kind.enumType}"`)}` : null;
  const removed = await tx.$queryRaw<{ tagId: string }[]>`
    DELETE FROM ${table}
    WHERE ${owner} = ${link.ownerId} ${kind ? Prisma.sql`AND kind = ${kind}` : Prisma.empty} AND NOT ("tagId" = ANY(${tagIds}::text[]))
    RETURNING "tagId"`;
  const added =
    tagIds.length === 0
      ? []
      : await tx.$queryRaw<{ tagId: string }[]>`
          INSERT INTO ${table} (${owner}, "tagId"${kind ? Prisma.sql`, kind` : Prisma.empty})
          SELECT ${link.ownerId}, u."tagId"${kind ? Prisma.sql`, ${kind}` : Prisma.empty} FROM unnest(${tagIds}::text[]) AS u("tagId")
          ON CONFLICT DO NOTHING
          RETURNING "tagId"`;
  usage.add(removed.map((r) => r.tagId), -1);
  usage.add(added.map((r) => r.tagId), 1);
}

export async function setUserTags(userId: string, kind: UserTagKind, names: string[], tx: Tx, usage: TagUsageChanges) {
  await replaceTagLinks({ table: "UserTag", ownerColumn: "userId", ownerId: userId, kind: { enumType: "UserTagKind", value: kind } }, names, tx, usage);
}

export async function setProjectTags(projectId: string, kind: ProjectTagKind, names: string[], tx: Tx, usage: TagUsageChanges) {
  await replaceTagLinks({ table: "ProjectTag", ownerColumn: "projectId", ownerId: projectId, kind: { enumType: "ProjectTagKind", value: kind } }, names, tx, usage);
}

export async function setOrganizationTags(organizationId: string, names: string[], tx: Tx, usage: TagUsageChanges) {
  await replaceTagLinks({ table: "OrganizationTag", ownerColumn: "organizationId", ownerId: organizationId }, names, tx, usage);
}

export async function setOpportunityTags(opportunityId: string, kind: OpportunityTagKind, names: string[], tx: Tx, usage: TagUsageChanges) {
  await replaceTagLinks({ table: "OpportunityTag", ownerColumn: "opportunityId", ownerId: opportunityId, kind: { enumType: "OpportunityTagKind", value: kind } }, names, tx, usage);
}

export async function setPostTags(postId: string, names: string[], tx: Tx, usage: TagUsageChanges) {
  await replaceTagLinks({ table: "PostTag", ownerColumn: "postId", ownerId: postId }, names, tx, usage);
}

/** Tags locked and recounted per reconciliation transaction. */
export const TAG_USAGE_CHUNK_SIZE = 500;

/**
 * Locks the tags it can (`FOR NO KEY UPDATE SKIP LOCKED`: never blocks the links that reference a tag,
 * never waits on, or deadlocks with, a `TagUsageChanges.apply` in progress), then recounts only those
 * in a later statement and writes the counts that differ. A skipped tag is rechecked on the next run.
 */
async function reconcileTagChunk(ids: string[]) {
  return db.$transaction(async (tx) => {
    const locked = (await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Tag" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`).map((r) => r.id);
    if (locked.length === 0) return { locked: 0, fixed: 0 };
    const fixed = await tx.$executeRaw`
      UPDATE "Tag" t SET "usageCount" = c.n
      FROM (
        SELECT q.id, (
          (SELECT count(*) FROM "UserTag" x WHERE x."tagId" = q.id) +
          (SELECT count(*) FROM "ProjectTag" x WHERE x."tagId" = q.id) +
          (SELECT count(*) FROM "OrganizationTag" x WHERE x."tagId" = q.id) +
          (SELECT count(*) FROM "OpportunityTag" x WHERE x."tagId" = q.id) +
          (SELECT count(*) FROM "PostTag" x WHERE x."tagId" = q.id)
        )::int AS n
        FROM "Tag" q WHERE q.id = ANY(${locked}::text[])
      ) c
      WHERE t.id = c.id AND t."usageCount" IS DISTINCT FROM c.n`;
    return { locked: locked.length, fixed };
  });
}

/**
 * Recounts the usage of every tag, in chunks, and fixes the counts that drifted. Idempotent. A link
 * change that commits while its tag is recounted, with its `apply` still to come, can leave that count
 * off until the next run. `skipped` tags were locked by another transaction and are left to the next run.
 */
export async function reconcileTagUsage(opts: { chunkSize?: number } = {}) {
  const take = opts.chunkSize ?? TAG_USAGE_CHUNK_SIZE;
  let checked = 0;
  let fixed = 0;
  let skipped = 0;
  let after: string | undefined;
  for (;;) {
    const page = await db.tag.findMany({ where: after ? { id: { gt: after } } : {}, orderBy: { id: "asc" }, take, select: { id: true } });
    if (page.length === 0) break;
    const ids = page.map((t) => t.id);
    const r = await reconcileTagChunk(ids);
    checked += r.locked;
    fixed += r.fixed;
    skipped += ids.length - r.locked;
    if (page.length < take) break;
    after = ids[ids.length - 1];
  }
  return { checked, fixed, skipped };
}

/** Autocomplete: prefix matches first, then substring matches, most-used first. */
export async function suggestTags(query: string, limit = 8) {
  const q = query.trim();
  if (!q) return popularTags(limit);
  const slug = tagSlug(q);
  const rows = await db.tag.findMany({
    where: {
      OR: [
        { slug: { startsWith: slug } },
        { name: { contains: q, mode: "insensitive" } },
        ...(slug ? [{ slug: { contains: slug } }] : []),
      ],
    },
    orderBy: [{ usageCount: "desc" }, { name: "asc" }],
    take: 30,
    select: { slug: true, name: true, usageCount: true },
  });
  rows.sort((a, b) => Number(b.slug.startsWith(slug)) - Number(a.slug.startsWith(slug)) || b.usageCount - a.usageCount);
  return rows.slice(0, limit);
}

export async function popularTags(limit = 12) {
  return db.tag.findMany({
    where: { usageCount: { gt: 0 } },
    orderBy: [{ usageCount: "desc" }, { name: "asc" }],
    take: limit,
    select: { slug: true, name: true, usageCount: true },
  });
}

export async function getTagBySlug(slug: string) {
  return db.tag.findUnique({ where: { slug: tagSlug(slug) }, select: { id: true, slug: true, name: true, usageCount: true } });
}
