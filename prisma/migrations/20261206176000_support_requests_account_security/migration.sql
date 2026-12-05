-- LAUNCH-10 (#176): the public contact form and staff-assisted account recovery.
--
-- SupportRequest: messages sent through /contact (support, account recovery, abuse, takedown notices,
-- privacy and security reports), stored so none is lost when mail delivery fails, and forwarded to the
-- team address of their category by the `deliver-support-request` job. Not linked to an account.
--
-- ACCOUNT_SECURITY: an in-app notice the member always gets (no preference can turn it off), written
-- when an administrator recovers their account.

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'ACCOUNT_SECURITY';

-- CreateEnum
CREATE TYPE "SupportCategory" AS ENUM ('SUPPORT', 'ACCOUNT_RECOVERY', 'ABUSE', 'TAKEDOWN', 'PRIVACY', 'SECURITY');

-- CreateTable
CREATE TABLE "SupportRequest" (
    "id" TEXT NOT NULL,
    "category" "SupportCategory" NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "url" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportRequest_handledAt_createdAt_idx" ON "SupportRequest"("handledAt", "createdAt");
