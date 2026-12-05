-- Keyset pagination for search (PERF-12). Each sort ends with "id" as a tiebreak; these indexes
-- cover the default sorts that had no index on their leading key, so a cursor seek reads the index
-- in order instead of sorting every match.
--   Project "recent" (updatedAt DESC, id DESC): the default project search order.
--   Organization (updatedAt DESC, id DESC): the only organization search order.
--   Profile (updatedAt DESC, userId DESC): the only people search order (the unfiltered listing walks it).
-- Not added: Project(createdAt), Opportunity(status, publishedAt) and Post(status, createdAt)
-- already lead with the sort column (ties on id resolve with an incremental sort); the optional
-- project "name" and opportunity "deadline" sorts keep sorting their filtered matches.
CREATE INDEX "Project_updatedAt_id_idx" ON "Project"("updatedAt", "id");
CREATE INDEX "Organization_updatedAt_id_idx" ON "Organization"("updatedAt", "id");
CREATE INDEX "Profile_updatedAt_userId_idx" ON "Profile"("updatedAt", "userId");
