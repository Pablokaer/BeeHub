-- PERF-01: index-backed post search and tag pages.
--
-- 1. Post."searchVector": a weighted full-text document (tag names and slugs weight A, body weight B) behind a GIN
--    index, queried with websearch_to_tsquery in src/server/search.ts. The 'simple' configuration does no
--    stemming, so results do not depend on the post's language. Triggers keep it current: the Post trigger
--    when the body changes, the PostTag triggers when tags are added or removed. Tags are never renamed,
--    so there is no trigger on "Tag".
-- 2. PostTag."createdAt": a copy of Post."createdAt", set by trigger, so a tag page is a keyset scan on
--    ("tagId", "createdAt" DESC, "postId" DESC) instead of joining and sorting every post with the tag.
-- 3. Higher statistics on PostTag."tagId": tag usage is very skewed, and the default sample misestimates
--    popular tags.
--
-- The column and both indexes are also in schema.prisma, so `prisma migrate diff` stays clean.
-- The functions and triggers are outside Prisma's model, like the trigram indexes in the init migration.

-- AlterTable
ALTER TABLE "Post" ADD COLUMN "searchVector" tsvector;
ALTER TABLE "PostTag" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- The full-text document of one post. Each tag contributes its name ("Next.js"), its slug ("next-js", which
-- the parser also splits into "next" and "js") and its slug without hyphens ("nextjs").
CREATE FUNCTION post_search_document(post_id TEXT, body TEXT) RETURNS tsvector
LANGUAGE sql STABLE AS $$
  SELECT setweight(to_tsvector('simple', coalesce(
           (SELECT string_agg(concat_ws(' ', t.name, t.slug, replace(t.slug, '-', '')), ' ')
            FROM "PostTag" pt JOIN "Tag" t ON t.id = pt."tagId" WHERE pt."postId" = post_id), '')), 'A')
      || setweight(to_tsvector('simple', coalesce(body, '')), 'B')
$$;

CREATE FUNCTION post_set_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchVector" := post_search_document(NEW.id, NEW.body);
  RETURN NEW;
END
$$;

CREATE TRIGGER post_search_vector
BEFORE INSERT OR UPDATE OF body ON "Post"
FOR EACH ROW EXECUTE FUNCTION post_set_search_vector();

CREATE FUNCTION post_tag_set_created_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT p."createdAt" INTO NEW."createdAt" FROM "Post" p WHERE p.id = NEW."postId";
  RETURN NEW;
END
$$;

CREATE TRIGGER post_tag_created_at
BEFORE INSERT ON "PostTag"
FOR EACH ROW EXECUTE FUNCTION post_tag_set_created_at();

-- Statement-level, so tagging a post with several tags in one createMany rebuilds its document once.
-- Both triggers name their transition table "changed" (new rows on insert, old rows on delete).
CREATE FUNCTION post_tag_refresh_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Post" p SET "searchVector" = post_search_document(p.id, p.body)
  WHERE p.id IN (SELECT "postId" FROM changed);
  RETURN NULL;
END
$$;

CREATE TRIGGER post_tag_search_vector_insert
AFTER INSERT ON "PostTag" REFERENCING NEW TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION post_tag_refresh_search_vector();

CREATE TRIGGER post_tag_search_vector_delete
AFTER DELETE ON "PostTag" REFERENCING OLD TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION post_tag_refresh_search_vector();

-- Backfill existing rows.
UPDATE "PostTag" pt SET "createdAt" = p."createdAt" FROM "Post" p WHERE p.id = pt."postId";
UPDATE "Post" SET "searchVector" = post_search_document(id, body);

-- DropIndex
DROP INDEX "PostTag_tagId_idx";

-- CreateIndex
CREATE INDEX "Post_searchVector_idx" ON "Post" USING GIN ("searchVector");

-- CreateIndex
CREATE INDEX "PostTag_tagId_createdAt_postId_idx" ON "PostTag"("tagId", "createdAt" DESC, "postId" DESC);

ALTER TABLE "PostTag" ALTER COLUMN "tagId" SET STATISTICS 1000;
ANALYZE "Post";
ANALYZE "PostTag";
