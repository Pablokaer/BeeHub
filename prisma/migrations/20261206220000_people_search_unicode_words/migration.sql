-- PERF-02 (#220): people search words for any database locale, and a username trigram index.
--
-- search_words (profile_search_vector migration) split text on '[^[:alnum:]]+'. Under a C-locale
-- database (lc_ctype C, common on managed Postgres), [[:alnum:]] only knows ASCII, so "João" became the
-- two words "jo" and "o", and a search for "joão" also matched "Jo Otto". The class below spells out the
-- word characters as code point ranges instead, which the regex engine applies the same way under every
-- locale: ASCII letters and digits, and letters of the other scripts (Latin-1 letters, Latin Extended,
-- combining accents, Greek, Cyrillic, Hebrew, Arabic, Indic, CJK, Hangul, fullwidth forms, and the
-- supplementary planes except emoji). Punctuation and symbols (U+0080-U+00BF except ª µ º, × ÷, General
-- Punctuation, CJK punctuation, emoji) still separate words.
-- Latin-1 capitals are also lowercased here: to_tsvector lowercases only ASCII under a C locale, so
-- "JOÃO" and "joão" would otherwise be different words. Both the document (profile_search_document) and
-- the query (search_prefix_query) go through search_words, so they keep agreeing on what a word is.
--
-- The signature is unchanged, so CREATE OR REPLACE keeps the callers; every stored document is rebuilt
-- below. The UPDATE sets only "searchVector", so the Profile trigger and Prisma's updatedAt are not touched.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE OR REPLACE FUNCTION search_words(input TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
    translate(coalesce(input, ''), 'ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞ', 'àáâãäåæçèéêëìíîïðñòóôõöøùúûüýþ'),
    '[^0-9A-Za-z\u00AA\u00B5\u00BA\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u1FFF\u2C00-\u2DFF\u2E80-\u2FDF\u3040-\uD7FF\uF900-\uFDFF\uFE70-\uFEFE\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF66-\uFFDC\U00010000-\U0001EFFF\U00020000-\U0003FFFF]+',
    ' ', 'g')
$$;

-- Rebuild every document with the new word split.
UPDATE "Profile" SET "searchVector" = profile_search_document("userId", "displayName", headline, bio);

-- Username substring search (searchPeople: a single word of 3+ characters also finds usernames that
-- contain it). "username" is citext, which has no trigram operator class, so the index is on its text
-- value; the query uses the same expression (username::text ILIKE ...). Outside schema.prisma, like the
-- other trigram indexes (init migration).
CREATE INDEX "User_username_trgm" ON "User" USING GIN ((username::text) gin_trgm_ops);

ANALYZE "Profile";
ANALYZE "User";
