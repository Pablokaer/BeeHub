-- AlterEnum
ALTER TYPE "EmailStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "EmailOutbox" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "emailOutboxId" TEXT;

-- CreateIndex
CREATE INDEX "Notification_emailOutboxId_idx" ON "Notification"("emailOutboxId");

-- CreateIndex
CREATE INDEX "EmailOutbox_userId_status_idx" ON "EmailOutbox"("userId", "status");
