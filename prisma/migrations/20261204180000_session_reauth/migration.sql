-- AlterTable
ALTER TABLE "Session" ADD COLUMN "authenticatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Existing sessions last checked the password when they were created.
UPDATE "Session" SET "authenticatedAt" = "createdAt";
