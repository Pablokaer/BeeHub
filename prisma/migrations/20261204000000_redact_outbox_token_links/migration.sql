-- SEC-02: bodies stored before outbox bodies became opt-in (MAIL_STORE_BODIES, local development only)
-- can hold live verification and reset links, which are bearer credentials. Redact every stored body
-- that contains a token link. One-off and idempotent: the placeholder holds no "token=".
-- Deleting old outbox rows altogether is the retention purge (#16, DATA-01).
UPDATE "EmailOutbox"
SET "text" = '[Email body redacted: it contained a verification or reset link]'
WHERE "text" LIKE '%token=%';
