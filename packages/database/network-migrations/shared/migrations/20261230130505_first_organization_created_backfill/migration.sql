-- Records the first Organization of everyone who created one before. No
-- Organization changes: each keeps "freeCreditsEligible" = true.
-- The creator is the member added with the Organization, whatever their role is
-- now. Better Auth adds them right after it, so an invited member is later.
UPDATE "user" AS person
SET "firstOrganizationCreatedAt" = created."at"
FROM (
  SELECT member."userId", min(organization."createdAt") AS "at"
  FROM "member" AS member
  JOIN "organization" AS organization ON organization.id = member."organizationId"
  WHERE member."createdAt" < organization."createdAt" + interval '10 seconds'
  GROUP BY member."userId"
) AS created
WHERE person.id = created."userId"
  AND person."firstOrganizationCreatedAt" IS NULL;
