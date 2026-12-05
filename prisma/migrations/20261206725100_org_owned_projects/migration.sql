-- SEC-06: organizations, not the creating member, own their projects.
-- Data-only migration (no schema change). Org OWNER/ADMIN now act as project owner, so org
-- projects carry no direct OWNER. Existing direct owners of org projects become ADMIN while
-- they are still in the organization, and EDITOR once they have left it. Direct admins who
-- are no longer org members also become EDITOR, matching removeOrgMember: a former member
-- keeps no control over the org's projects.
UPDATE "ProjectMember" pm
SET "role" = CASE
    WHEN EXISTS (
      SELECT 1 FROM "OrganizationMember" om
      WHERE om."organizationId" = p."organizationId" AND om."userId" = pm."userId"
    ) THEN 'ADMIN'::"MemberRole"
    ELSE 'EDITOR'::"MemberRole"
  END
FROM "Project" p
WHERE pm."projectId" = p."id"
  AND p."organizationId" IS NOT NULL
  AND pm."role" = 'OWNER';

UPDATE "ProjectMember" pm
SET "role" = 'EDITOR'::"MemberRole"
FROM "Project" p
WHERE pm."projectId" = p."id"
  AND p."organizationId" IS NOT NULL
  AND pm."role" = 'ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM "OrganizationMember" om
    WHERE om."organizationId" = p."organizationId" AND om."userId" = pm."userId"
  );
