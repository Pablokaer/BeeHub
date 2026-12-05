-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "contentHash" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "contentHash" TEXT;

-- AlterTable
ALTER TABLE "Report" ADD COLUMN     "automatic" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Message_senderId_createdAt_idx" ON "Message"("senderId", "createdAt");
