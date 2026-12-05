-- PERF-11: index-backed people search.
--
-- Profile."searchVector": one weighted full-text document per member (username and display name weight A,
-- skill and interest tag names and slugs weight B, headline and bio weight C) behind a GIN index, queried
-- with prefix words (search_prefix_query, 'word:*') in searchPeople (src/server/search.ts). It replaces six ILIKE
-- predicates over User, Profile and UserTag with one indexed match on a single join.
--
-- Like Post."searchVector" (post_search_vector migration) it uses the 'simple' configuration (no stemming),
-- and every field is reduced to runs of letters and digits first, so "next.js", "pablo-c" or "React/Node"
-- index the same plain words the query side splits a term into. The username is also indexed with its
-- separators removed ("pablo-c" -> "pabloc"), and tag slugs without hyphens ("next-js" -> "nextjs").
--
-- Triggers keep it current: the Profile trigger when the name, headline or bio changes, the User trigger
-- when the username changes, the UserTag triggers when skills or interests are added or removed. Tags are
-- never renamed, so there is no trigger on "Tag".
--
-- The column and the index are also in schema.prisma, so `prisma migrate diff` stays clean.
-- The functions and triggers are outside Prisma's model, like the trigram indexes in the init migration.

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN "searchVector" tsvector;

-- Letters and digits only, every other run of characters becomes one space.
CREATE FUNCTION search_words(input TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(coalesce(input, ''), '[^[:alnum:]]+', ' ', 'g')
$$;

-- The query side: every word of the input (split by search_words, so both sides agree on what a word is)
-- must prefix-match a word of the document. At most 12 words. No words gives an empty query, which matches
-- nothing. The words hold only letters and digits, so the string passed to to_tsquery is always valid syntax.
CREATE FUNCTION search_prefix_query(input TEXT) RETURNS tsquery
LANGUAGE sql IMMUTABLE AS $$
  SELECT to_tsquery('simple', coalesce(string_agg(w || ':*', ' & '), ''))
  FROM (SELECT w FROM regexp_split_to_table(btrim(search_words(input)), ' ') w WHERE w <> '' LIMIT 12) words
$$;

-- The full-text document of one member.
CREATE FUNCTION profile_search_document(user_id TEXT, display_name TEXT, headline TEXT, bio TEXT) RETURNS tsvector
LANGUAGE sql STABLE AS $$
  SELECT setweight(to_tsvector('simple', concat_ws(' ',
           (SELECT search_words(u.username::text) || ' ' || regexp_replace(u.username::text, '[^[:alnum:]]+', '', 'g')
            FROM "User" u WHERE u.id = user_id),
           search_words(display_name))), 'A')
      || setweight(to_tsvector('simple', coalesce(
           (SELECT string_agg(concat_ws(' ', search_words(t.name), search_words(t.slug), replace(t.slug, '-', '')), ' ')
            FROM "UserTag" ut JOIN "Tag" t ON t.id = ut."tagId" WHERE ut."userId" = user_id), '')), 'B')
      || setweight(to_tsvector('simple', search_words(headline) || ' ' || search_words(bio)), 'C')
$$;

CREATE FUNCTION profile_set_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchVector" := profile_search_document(NEW."userId", NEW."displayName", NEW.headline, NEW.bio);
  RETURN NEW;
END
$$;

CREATE TRIGGER profile_search_vector
BEFORE INSERT OR UPDATE OF "displayName", headline, bio ON "Profile"
FOR EACH ROW EXECUTE FUNCTION profile_set_search_vector();

CREATE FUNCTION user_refresh_profile_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Profile" pr SET "searchVector" = profile_search_document(pr."userId", pr."displayName", pr.headline, pr.bio)
  WHERE pr."userId" = NEW.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER user_profile_search_vector
AFTER UPDATE OF username ON "User"
FOR EACH ROW WHEN (OLD.username IS DISTINCT FROM NEW.username)
EXECUTE FUNCTION user_refresh_profile_search_vector();

-- Statement-level, so setting several skills in one createMany rebuilds the document once.
-- Both triggers name their transition table "changed" (new rows on insert, old rows on delete).
CREATE FUNCTION user_tag_refresh_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Profile" pr SET "searchVector" = profile_search_document(pr."userId", pr."displayName", pr.headline, pr.bio)
  WHERE pr."userId" IN (SELECT "userId" FROM changed);
  RETURN NULL;
END
$$;

CREATE TRIGGER user_tag_search_vector_insert
AFTER INSERT ON "UserTag" REFERENCING NEW TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION user_tag_refresh_search_vector();

CREATE TRIGGER user_tag_search_vector_delete
AFTER DELETE ON "UserTag" REFERENCING OLD TABLE AS changed
FOR EACH STATEMENT EXECUTE FUNCTION user_tag_refresh_search_vector();

-- Backfill existing rows.
UPDATE "Profile" SET "searchVector" = profile_search_document("userId", "displayName", headline, bio);

-- CreateIndex
CREATE INDEX "Profile_searchVector_idx" ON "Profile" USING GIN ("searchVector");

ANALYZE "Profile";
