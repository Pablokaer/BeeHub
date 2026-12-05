-- Hand-written. The notification digest reads only the unclaimed QUEUED notifications, oldest first
-- (src/server/notification-email.ts). This partial index holds exactly those rows, in the digest's
-- keyset order, so the digest no longer scans the whole table. A row leaves it when a digest claims it
-- (emailOutboxId set) or when its email status changes.
--
-- Not in schema.prisma: Prisma 7.10 supports partial indexes only behind the "partialIndexes" preview
-- feature, and this project keeps its partial indexes in SQL (like "Invitation_pending_project" and
-- "Post_unique_plain_share" in the init migration). `prisma migrate dev` may therefore propose a
-- DROP INDEX for it: delete that line from the generated migration.
CREATE INDEX "Notification_email_queued_idx" ON "Notification" ("createdAt", "id")
  WHERE "emailStatus" = 'QUEUED' AND "emailOutboxId" IS NULL;
