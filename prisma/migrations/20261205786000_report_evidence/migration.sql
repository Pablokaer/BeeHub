-- Moderation evidence (MOD-02): a staff-only snapshot of the reported content, kept with the
-- report until 180 days after it is resolved (purge-report-evidence scheduled task).
-- AlterTable
ALTER TABLE "Report" ADD COLUMN "evidence" JSONB;
