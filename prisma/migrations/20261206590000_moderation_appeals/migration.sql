-- Moderation notices and appeals (MOD-01).
-- Suspensions record who imposed them and that moderator's role, so only the same or a
-- higher rank can lift them. Members can appeal removals and suspensions; a suspended
-- member, who can't sign in, appeals through an emailed APPEAL token.

-- CreateEnum
CREATE TYPE "AppealStatus" AS ENUM ('OPEN', 'UPHELD', 'OVERTURNED');

-- AlterEnum
ALTER TYPE "AuthTokenType" ADD VALUE 'APPEAL';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'MODERATION_NOTICE';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedById" TEXT,
ADD COLUMN     "suspendedByRole" "SiteRole",
ADD COLUMN     "suspensionReason" TEXT;

-- CreateTable
CREATE TABLE "Appeal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "targetType" "ReportTarget" NOT NULL,
    "targetId" TEXT NOT NULL,
    "reportId" TEXT,
    "message" TEXT NOT NULL,
    "status" "AppealStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Appeal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Appeal_status_createdAt_idx" ON "Appeal"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Appeal_targetType_targetId_idx" ON "Appeal"("targetType", "targetId");

-- CreateIndex
CREATE INDEX "Appeal_userId_idx" ON "Appeal"("userId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_suspendedById_fkey" FOREIGN KEY ("suspendedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appeal" ADD CONSTRAINT "Appeal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appeal" ADD CONSTRAINT "Appeal_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: existing suspensions take their suspender from the latest suspension audit entry.
-- Suspensions with no such entry keep a NULL role, which only an ADMIN can lift.
UPDATE "User" u
SET "suspendedById" = a."actorId", "suspendedByRole" = s."role", "suspendedAt" = a."createdAt"
FROM (
  SELECT DISTINCT ON ("entityId") "entityId", "actorId", "createdAt"
  FROM "AuditLog"
  WHERE "action" = 'moderation.user_suspended' AND "entityType" = 'User'
  ORDER BY "entityId", "createdAt" DESC
) a
JOIN "User" s ON s."id" = a."actorId"
WHERE u."id" = a."entityId" AND u."status" = 'SUSPENDED' AND s."role" IN ('MODERATOR', 'ADMIN');
