-- AlterEnum
ALTER TYPE "AuthTokenType" ADD VALUE 'EMAIL_CHANGE';
ALTER TYPE "AuthTokenType" ADD VALUE 'EMAIL_REVERT';

-- AlterTable
ALTER TABLE "User" ADD COLUMN "pendingEmail" CITEXT;

-- AlterTable
ALTER TABLE "AuthToken" ADD COLUMN "email" CITEXT;
