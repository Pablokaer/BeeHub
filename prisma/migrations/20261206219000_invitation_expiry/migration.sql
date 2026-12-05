-- SEC-19 (#219): invitations expire INVITATION_EXPIRY_DAYS (14) after they are sent.
-- Existing invitations get the same policy from their send date, so pending ones older than 14 days
-- are expired from now on (they can be declined, cancelled or sent again, but not accepted).
ALTER TABLE "Invitation" ADD COLUMN "expiresAt" TIMESTAMP(3);
UPDATE "Invitation" SET "expiresAt" = "createdAt" + INTERVAL '14 days';
-- The default keeps inserts from the previous release (which don't set the column) working during a
-- rolling deploy; the application always sets it from INVITATION_EXPIRY_DAYS (src/server/invitations.ts).
ALTER TABLE "Invitation" ALTER COLUMN "expiresAt" SET DEFAULT (CURRENT_TIMESTAMP + '14 days'::interval);
ALTER TABLE "Invitation" ALTER COLUMN "expiresAt" SET NOT NULL;

-- The daily purge-expired-invitations task looks up PENDING invitations by expiry.
CREATE INDEX "Invitation_status_expiresAt_idx" ON "Invitation"("status", "expiresAt");
