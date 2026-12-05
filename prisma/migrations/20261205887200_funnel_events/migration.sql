-- Activation funnel (PROD-01): the first time each member reaches a funnel step.
-- No IP, user agent or content is stored. Rows are removed with the account.
CREATE TYPE "FunnelEventType" AS ENUM ('SIGNUP', 'EMAIL_VERIFIED', 'PROFILE_COMPLETED', 'PROJECT_CREATED', 'OPPORTUNITY_PUBLISHED', 'APPLICATION_SENT', 'APPLICATION_ACCEPTED');

CREATE TABLE "FunnelEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "FunnelEventType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FunnelEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FunnelEvent_userId_type_key" ON "FunnelEvent"("userId", "type");

CREATE INDEX "FunnelEvent_type_createdAt_idx" ON "FunnelEvent"("type", "createdAt");

ALTER TABLE "FunnelEvent" ADD CONSTRAINT "FunnelEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
