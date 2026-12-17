-- CMO's web client records its sign-ups as `cmo` (ADR 0052). Production CMO's
-- client is the one registered with its callback; a preview database forks
-- mainnet, so it inherits the value. Elsewhere no row matches and nothing
-- changes. Only a client that has no origin yet is set. Row updates take no
-- table lock that would need a lock timeout.
UPDATE "oauthClient"
SET "signUpOrigin" = 'cmo'
WHERE 'https://app.cmo.xyz/api/auth/callback/sokosumi' = ANY ("redirectUris")
  AND "signUpOrigin" IS NULL;

-- The one-time correction ADR 0052 names: that client's earlier sign-ups,
-- recorded `unknown` while it had no origin, become `cmo`. Email A reads
-- sign-ups from its launch (2026-12-16) on and the welcome only the last six
-- hours, so an older sign-up gets neither.
UPDATE "sign_up_context" AS s
SET "origin" = 'cmo'
FROM "oauthClient" AS c
WHERE s."origin" = 'unknown'
  AND s."clientId" = c."clientId"
  AND c."signUpOrigin" = 'cmo'
  AND 'https://app.cmo.xyz/api/auth/callback/sokosumi' = ANY (c."redirectUris");
