-- Precomputed "Best match" scores per member and opportunity (src/server/match-scores.ts), so the
-- match sort orders and paginates in SQL instead of scoring a capped batch in memory.
-- Rows are a cache: filled on read, deleted when the profile or the opportunity changes, and only
-- used while "stamp" (scoring version + member inputs) and "opportunityUpdatedAt" are current.
CREATE TABLE "OpportunityMatchScore" (
    "userId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "stamp" TEXT NOT NULL,
    "opportunityUpdatedAt" TIMESTAMP(3) NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpportunityMatchScore_pkey" PRIMARY KEY ("userId","opportunityId")
);

CREATE INDEX "OpportunityMatchScore_userId_score_idx" ON "OpportunityMatchScore"("userId", "score" DESC);
CREATE INDEX "OpportunityMatchScore_opportunityId_idx" ON "OpportunityMatchScore"("opportunityId");

ALTER TABLE "OpportunityMatchScore" ADD CONSTRAINT "OpportunityMatchScore_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpportunityMatchScore" ADD CONSTRAINT "OpportunityMatchScore_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
