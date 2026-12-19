#!/usr/bin/env node

/**
 * Upsert known Better Auth credential users on an agent Neon branch only.
 *
 * Safety: requires cloud-agent-* branch in provision state (or localhost + FORCE).
 * Never targets production/main parent.
 */

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NETWORK_TO_SHARED_KEYS } from "../../apps/core/src/lib/db/crossing-keys.ts";
import { readState } from "./apply-env.mjs";
import { assertAgentFixtureSafety } from "./assert-agent-database.mjs";
import {
  AUTH_FIXTURES,
  FIXTURE_PASSWORD,
  fixtureWantsOrganization,
  fixtureWantsPersonalWorkspace,
  fixtureWantsPreprod,
} from "./fixtures.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function log(message) {
  console.log(`[agent-db] ${message}`);
}

const { v7: uuidv7 } = await importFromCore("uuid");

const ZERO_WORKSPACE_RESET_SAVEPOINT = "zero_workspace_reset";

/**
 * Agent and local databases are built on the split layout only. Names a
 * shared table as `sharedTable` of `@sokosumi/database/sql-tables` does
 * (plain Node cannot import that module: it needs the generated client).
 * @type {SharedTable}
 */
const sharedTable = (table) => `"shared"."${table}"`;
const networkSchemas = ["mainnet", "preprod"];

/**
 * @typedef {(table: "account" | "member" | "organization" | "preprod_access_change" | "project" | "session" | "soko_bot" | "user" | "workspace") => string} SharedTable
 */

/**
 * @typedef {readonly [
 *   child: string,
 *   columns: readonly string[],
 *   parent: string,
 *   onDelete: string,
 *   onUpdate: string,
 *   nullable: boolean,
 *   owners: readonly string[],
 * ]} CrossingKey
 */

/**
 * The keys a personal Workspace's delete owns, read from Core's list at run
 * time. Refuses a key whose parent the seed does not read.
 *
 * @param {readonly CrossingKey[]} keys
 */
function personalWorkspaceKeys(keys) {
  const owned = keys.filter(([, , , , , , owners]) =>
    owners.includes("personal workspace"),
  );
  for (const [child, columns, parent] of owned) {
    if (
      !["workspace", "project", "soko_bot"].includes(parent) ||
      columns.length !== 1
    ) {
      throw new Error(
        `Auth fixtures blocked: the key ${child}(${columns.join(", ")}) to ${parent} is owned by a personal workspace delete, and the seed does not read that parent`,
      );
    }
  }
  return owned;
}

/**
 * The ids a personal workspace's delete takes with it, as Core reads them
 * (`workspaceProjectIds`, `workspaceBotIds`): its Projects, and the Soko Bots
 * of those Projects or placed in the workspace itself.
 *
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {string} userId
 * @param {SharedTable} sharedTable
 */
async function personalWorkspaceParents(client, userId, sharedTable) {
  const workspaces = await client.query(
    `SELECT id FROM ${sharedTable("workspace")} WHERE "userId" = $1`,
    [userId],
  );
  const workspaceIds = (workspaces.rows ?? []).map((row) => row.id);
  if (workspaceIds.length === 0) {
    return { workspace: [], project: [], soko_bot: [] };
  }
  const projects = await client.query(
    `SELECT id FROM ${sharedTable("project")} WHERE "workspaceId" = ANY($1::uuid[])`,
    [workspaceIds],
  );
  const projectIds = (projects.rows ?? []).map((row) => row.id);
  const bots = await client.query(
    `SELECT id FROM ${sharedTable("soko_bot")}
     WHERE "projectId" = ANY($1::uuid[]) OR "workspaceId" = ANY($2::uuid[])`,
    [projectIds, workspaceIds],
  );
  return {
    workspace: workspaceIds,
    project: projectIds,
    soko_bot: (bots.rows ?? []).map((row) => row.id),
  };
}

/**
 * Best-effort delete of a personal workspace so zero fixtures stay durable.
 * Isolated via SAVEPOINT so Job/Task FK failures do not abort the rest of
 * the fixture transaction (admin/alice/bob password refresh still commits).
 *
 * The workspace is deleted only after a complete read of every Network schema
 * found no row that points at it, its Projects or its Soko Bots: a foreign
 * key that crosses schemas cannot be relied on to refuse the delete. Any
 * other outcome deletes nothing.
 *
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {{ userId: string, email: string }} fixtureUser
 * @param {SharedTable} sharedTable
 * @param {string[]} networkSchemas The distinct schema of each Network.
 * @param {readonly CrossingKey[]} [crossingKeys]
 */
export async function resetUnwantedPersonalWorkspace(
  client,
  fixtureUser,
  sharedTable,
  networkSchemas,
  crossingKeys = NETWORK_TO_SHARED_KEYS,
) {
  const keys = personalWorkspaceKeys(crossingKeys);
  try {
    await client.query(`SAVEPOINT ${ZERO_WORKSPACE_RESET_SAVEPOINT}`);
    const parents = await personalWorkspaceParents(
      client,
      fixtureUser.userId,
      sharedTable,
    );
    for (const schema of networkSchemas) {
      for (const [child, [column], parent] of keys) {
        const ids = parents[/** @type {keyof typeof parents} */ (parent)];
        if (ids.length === 0) continue;
        const found = await client.query(
          `SELECT 1 FROM "${schema}"."${child}" WHERE "${column}" = ANY($1::uuid[]) LIMIT 1`,
          [ids],
        );
        if (found.rowCount) {
          throw new Error(
            `a row of "${schema}"."${child}" (${column}) points at it`,
          );
        }
      }
    }
    await client.query(
      `DELETE FROM ${sharedTable("workspace")} WHERE "userId" = $1`,
      [fixtureUser.userId],
    );
    await client.query(`RELEASE SAVEPOINT ${ZERO_WORKSPACE_RESET_SAVEPOINT}`);
    return { reset: true };
  } catch (error) {
    try {
      await client.query(
        `ROLLBACK TO SAVEPOINT ${ZERO_WORKSPACE_RESET_SAVEPOINT}`,
      );
    } catch (_rollbackError) {
      // Outer transaction may already be unusable; caller still rolls back.
    }
    log(
      `Could not reset personal workspace for ${fixtureUser.email}: ${
        error instanceof Error ? error.message : String(error)
      }. Other fixtures still commit.`,
    );
    return { reset: false };
  }
}

/**
 * @param {string[]} failedEmails
 */
export function throwIfZeroWorkspaceResetFailed(failedEmails) {
  if (failedEmails.length === 0) {
    return;
  }
  throw new Error(
    `Auth fixtures committed, but personal workspace reset failed for: ${failedEmails.join(", ")}. Re-seed after deleting jobs/tasks on those workspaces, or reset the agent branch.`,
  );
}

/**
 * Restore the no-organization contract for opt-out fixtures (zero).
 *
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {{ userId: string }} fixtureUser
 * @param {SharedTable} sharedTable
 */
export async function clearUnwantedOrganizationMemberships(
  client,
  fixtureUser,
  sharedTable,
) {
  await client.query(
    `DELETE FROM ${sharedTable("member")} WHERE "userId" = $1`,
    [fixtureUser.userId],
  );
  await client.query(
    `UPDATE ${sharedTable("user")} SET "preferredOrganizationId" = NULL WHERE id = $1`,
    [fixtureUser.userId],
  );
  await client.query(
    `UPDATE ${sharedTable("session")} SET "activeOrganizationId" = NULL WHERE "userId" = $1`,
    [fixtureUser.userId],
  );
}

export const PREPROD_FIXTURE_REASON = "Agent auth fixture";

/**
 * Sets a fixture's Preprod flag, as `setPreprodAccess` does for the admin
 * page: one conditional update, and a change record only when it changed the
 * row, so a value the row already holds writes nothing.
 *
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {{ type: "user" | "organization", id: string }} target
 * @param {boolean} wanted
 * @param {string} operatorId The admin fixture's user id.
 * @param {SharedTable} sharedTable
 * @param {() => string} [newId] A UUID v7 for the change row.
 */
export async function setFixturePreprodAccess(
  client,
  target,
  wanted,
  operatorId,
  sharedTable,
  newId = uuidv7,
) {
  const table = sharedTable(target.type);
  const updated = await client.query(
    `UPDATE ${table} SET "preprodEnabled" = $2
     WHERE id = $1 AND "preprodEnabled" = NOT $2
     RETURNING id`,
    [target.id, wanted],
  );
  if (updated.rowCount) {
    await client.query(
      `INSERT INTO ${sharedTable("preprod_access_change")}
         (id, "createdAt", "targetType", "targetId", enabled, "operatorId", reason)
       VALUES ($1, now(), $2, $3, $4, $5, $6)`,
      [
        newId(),
        target.type,
        target.id,
        wanted,
        operatorId,
        PREPROD_FIXTURE_REASON,
      ],
    );
    return { changed: true };
  }
  const row = await client.query(`SELECT id FROM ${table} WHERE id = $1`, [
    target.id,
  ]);
  if (!row.rowCount) {
    throw new Error(
      `Auth fixtures: the ${target.type} row ${target.id} is gone`,
    );
  }
  return { changed: false };
}

/**
 * Resolve packages that live under apps/core (not hoisted to root).
 * @param {string} specifier
 */
async function importFromCore(specifier) {
  const require = createRequire(
    path.join(REPO_ROOT, "apps", "core", "package.json"),
  );
  const resolved = require.resolve(specifier);
  return import(resolved);
}

/**
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {object} fixture
 * @param {string} passwordHash
 * @param {SharedTable} sharedTable
 * @param {string[]} networkSchemas
 */
async function upsertFixtureUser(
  client,
  fixture,
  passwordHash,
  sharedTable,
  networkSchemas,
) {
  const existing = await client.query(
    `SELECT id FROM ${sharedTable("user")} WHERE email = $1 LIMIT 1`,
    [fixture.email],
  );

  const now = new Date();
  let userId;

  if (existing.rowCount && existing.rows[0]?.id) {
    userId = existing.rows[0].id;
    await client.query(
      `UPDATE ${sharedTable("user")}
       SET name = $2,
           "emailVerified" = true,
           role = $3,
           banned = false,
           "updatedAt" = $4,
           "termsAccepted" = true
       WHERE id = $1`,
      [userId, fixture.name, fixture.role, now],
    );
  } else {
    userId = randomUUID();
    await client.query(
      `INSERT INTO ${sharedTable("user")} (
         id, name, email, "emailVerified", role, "createdAt", "updatedAt",
         "marketingOptIn", "termsAccepted", "notificationsOptIn"
       ) VALUES ($1, $2, $3, true, $4, $5, $5, false, true, true)`,
      [userId, fixture.name, fixture.email, fixture.role, now],
    );
  }

  const account = await client.query(
    `SELECT id FROM ${sharedTable("account")}
     WHERE "userId" = $1 AND "providerId" = 'credential'
     LIMIT 1`,
    [userId],
  );

  if (account.rowCount && account.rows[0]?.id) {
    await client.query(
      `UPDATE ${sharedTable("account")}
       SET password = $2,
           "accountId" = $3,
           "updatedAt" = $4
       WHERE id = $1`,
      [account.rows[0].id, passwordHash, userId, now],
    );
  } else {
    await client.query(
      `INSERT INTO ${sharedTable("account")} (
         id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt"
       ) VALUES ($1, $2, 'credential', $2, $3, $4, $4)`,
      [randomUUID(), userId, passwordHash, now],
    );
  }

  if (fixtureWantsPersonalWorkspace(fixture)) {
    await client.query(
      `INSERT INTO ${sharedTable("workspace")} (id, "userId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $3)
       ON CONFLICT ("userId") DO NOTHING`,
      [randomUUID(), userId, now],
    );
    return { userId, personalWorkspaceReset: null };
  }

  // Keep zero-workspace fixtures durable across re-seed after accidental
  // lazy-create (workspace middleware upsert on other Core routes).
  const reset = await resetUnwantedPersonalWorkspace(
    client,
    { userId, email: fixture.email },
    sharedTable,
    networkSchemas,
  );
  return { userId, personalWorkspaceReset: reset.reset };
}

/**
 * Ensure each fixture user owns at least one organization (member role owner)
 * plus an organization workspace. Idempotent on organization.slug.
 *
 * @param {import("pg").PoolClient | import("pg").Client} client
 * @param {string} userId
 * @param {{ name: string, slug: string }} organization
 * @param {SharedTable} sharedTable
 */
async function upsertFixtureOrganization(
  client,
  userId,
  organization,
  sharedTable,
) {
  const now = new Date();

  const existing = await client.query(
    `SELECT id FROM ${sharedTable("organization")} WHERE slug = $1 LIMIT 1`,
    [organization.slug],
  );

  let organizationId;
  if (existing.rowCount && existing.rows[0]?.id) {
    organizationId = existing.rows[0].id;
    await client.query(
      `UPDATE ${sharedTable("organization")}
       SET name = $2
       WHERE id = $1`,
      [organizationId, organization.name],
    );
  } else {
    organizationId = randomUUID();
    await client.query(
      `INSERT INTO ${sharedTable("organization")} (id, name, slug, "createdAt")
       VALUES ($1, $2, $3, $4)`,
      [organizationId, organization.name, organization.slug, now],
    );
  }

  await client.query(
    `INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt")
     VALUES ($1, $2, $3, 'owner', $4)
     ON CONFLICT ("userId", "organizationId") DO UPDATE
       SET role = 'owner'`,
    [randomUUID(), userId, organizationId, now],
  );

  await client.query(
    `INSERT INTO ${sharedTable("workspace")} (id, "organizationId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $3)
     ON CONFLICT ("organizationId") DO NOTHING`,
    [randomUUID(), organizationId, now],
  );

  return organizationId;
}

/** Refuses every database but a disposable local `soko_e2e`. */
function playwrightDatabaseUrl() {
  const databaseUrl = process.env.DATABASE_URL;
  // Container jobs reach the disposable service by its Actions service name.
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    databaseUrl !== "postgresql://user:password@postgres:5432/soko_e2e"
  ) {
    assertAgentFixtureSafety({ databaseUrl, force: true });
    const target = new URL(databaseUrl);
    if (target.pathname !== "/soko_e2e" || target.search) {
      throw new Error(
        "Playwright requires a disposable local soko_e2e database",
      );
    }
  }
  return databaseUrl;
}

/**
 * One fresh owner per Playwright test, with an optional teammate in the same
 * Organization. The disposable database owns teardown.
 *
 * @param {{ name?: string, teammate?: string }} [options]
 */
export async function seedPlaywrightUser({
  name = "Playwright",
  teammate,
  personalWorkspace = true,
} = {}) {
  const databaseUrl = playwrightDatabaseUrl();
  const [{ hashPassword }, { default: pg }] = await Promise.all([
    importFromCore("better-auth/crypto"),
    importFromCore("pg"),
  ]);
  const slug = `e2e-${randomUUID()}`;
  const email = `${slug}@sokosumi.test`;
  const password = randomUUID();
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const passwordHash = await hashPassword(password);
    const { userId } = await upsertFixtureUser(
      client,
      {
        email,
        name,
        role: "user",
        createPersonalWorkspace: personalWorkspace,
      },
      passwordHash,
      sharedTable,
      networkSchemas,
    );
    const organizationId = await upsertFixtureOrganization(
      client,
      userId,
      { name: "Test Studio", slug },
      sharedTable,
    );
    let mate;
    if (teammate) {
      mate = { email: `${slug}-mate@sokosumi.test`, password };
      const { userId: mateId } = await upsertFixtureUser(
        client,
        { email: mate.email, name: teammate, role: "user" },
        passwordHash,
        sharedTable,
        networkSchemas,
      );
      await client.query(
        `INSERT INTO ${sharedTable("member")} (id, "userId", "organizationId", role, "createdAt")
         VALUES ($1, $2, $3, 'member', NOW())`,
        [randomUUID(), mateId, organizationId],
      );
    }
    await client.query("COMMIT");
    return { email, password, organizationId, teammate: mate };
  } finally {
    await client.end();
  }
}

/**
 * One free Mainnet Agent the catalog lists, and the rate the catalog refuses
 * to list without. The same row for every test: Web caches the catalog for all
 * users, so an Agent added after the first read would not show.
 */
export async function seedPlaywrightCatalogAgent() {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const id = "e2e-catalog-agent";
  const name = "E2E Research Scout";
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO "mainnet"."CreditCost" (id, "updatedAt", unit, "centsPerUnit")
       VALUES ($1, NOW(), $1, 1) ON CONFLICT DO NOTHING`,
      [id],
    );
    await client.query(
      `INSERT INTO "mainnet"."AgentPricing" (id, "updatedAt", "pricingType")
       VALUES ($1, NOW(), 'FREE') ON CONFLICT DO NOTHING`,
      [id],
    );
    await client.query(
      `INSERT INTO "mainnet"."Agent" (
         id, "updatedAt", "blockchainIdentifier", name, description,
         "apiBaseUrl", "isShown", "lastUptimeCheck", "uptimeCount",
         "uptimeCheckCount", "pricingId"
       ) VALUES ($1, NOW(), $1, $2, 'Finds sources for a question.',
         'https://agent.example.invalid', true, NOW(), 1, 1, $1)
       ON CONFLICT DO NOTHING`,
      [id, name],
    );
    await client.query("COMMIT");
    return { name };
  } finally {
    await client.end();
  }
}

/**
 * One whitelisted Coworker with `tasks` capability for journeys that search
 * or assign a Coworker. Idempotent fixed row.
 */
export async function seedPlaywrightCoworker() {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const vendorId = "00000000-0000-4000-8000-0000000e2e01";
  const id = "e2e-seo-coworker";
  const slug = "e2e-seo-coworker";
  const name = "E2E SEO Helper";
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO "shared"."vendor" (id, "updatedAt", name, slug)
       VALUES ($1, NOW(), 'E2E Vendor', 'e2e-vendor')
       ON CONFLICT DO NOTHING`,
      [vendorId],
    );
    await client.query(
      `INSERT INTO "shared"."coworker" (
         id, "updatedAt", slug, name, "isWhitelisted", capabilities, "vendorId"
       ) VALUES ($1, NOW(), $2, $3, true, ARRAY['tasks']::text[], $4)
       ON CONFLICT DO NOTHING`,
      [id, slug, name, vendorId],
    );
    await client.query("COMMIT");
    return { id, name };
  } finally {
    await client.end();
  }
}

/**
 * Seeds one credit ledger top-up row for the given owner and Organization so
 * `/history` renders a non-empty list without needing mail.tm signup.
 *
 * @param {{ email: string, organizationId: string }} options
 */
export async function seedPlaywrightTransaction({ email, organizationId }) {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query(
      `SELECT id FROM ${sharedTable("user")} WHERE email = $1 LIMIT 1`,
      [email],
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      throw new Error(`Seeded user not found for email ${email}`);
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO "mainnet"."Transaction" (
         id, "updatedAt", amount, "userId", "organizationId"
       ) VALUES ($1, NOW(), $2, $3, $4)`,
      [id, "100000000000000", userId, organizationId],
    );
    await client.query("COMMIT");
    return { id };
  } finally {
    await client.end();
  }
}

/**
 * Seeds a third-party Coworker plus two Tasks owned by the seeded user:
 * one with a PENDING `TaskSpendApproval` and one with an OPEN_WINDOW Masumi
 * `TaskPaymentClaim`.
 *
 * @param {{ email: string, organizationId: string }} options
 */
export async function seedPlaywrightCoworkerCreditSafety({
  email,
  organizationId,
}) {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const vendorId = "00000000-0000-4000-8000-0000000e2e02";
  const coworkerId = "e2e-third-party-coworker";
  const coworkerSlug = "e2e-third-party-coworker";
  const coworkerName = "E2E Third-Party Helper";
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query(
      `SELECT id FROM ${sharedTable("user")} WHERE email = $1 LIMIT 1`,
      [email],
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      throw new Error(`Seeded user not found for email ${email}`);
    }
    const wsRes = await client.query(
      `SELECT id FROM ${sharedTable("workspace")} WHERE "organizationId" = $1 LIMIT 1`,
      [organizationId],
    );
    const workspaceId = wsRes.rows[0]?.id;
    if (!workspaceId) {
      throw new Error(`Workspace not found for organization ${organizationId}`);
    }
    await client.query(
      `INSERT INTO "shared"."vendor" (id, "updatedAt", name, slug, "trustTier")
       VALUES ($1, NOW(), 'E2E Third-Party Vendor', 'e2e-third-party-vendor', 'THIRD_PARTY')
       ON CONFLICT (id) DO NOTHING`,
      [vendorId],
    );
    await client.query(
      `INSERT INTO "shared"."coworker" (
         id, "updatedAt", slug, name, "isWhitelisted", "legacyUnrestricted",
         capabilities, "vendorId"
       ) VALUES ($1, NOW(), $2, $3, true, false, ARRAY['tasks']::text[], $4)
       ON CONFLICT (id) DO NOTHING`,
      [coworkerId, coworkerSlug, coworkerName, vendorId],
    );

    const approvalTaskId = randomUUID();
    const approvalId = randomUUID();
    await client.query(
      `INSERT INTO "shared"."task" (
         id, "updatedAt", "ownerId", "organizationId", "workspaceId",
         name, description, status, "assigneeId", "creatorUserId"
       ) VALUES ($1, NOW(), $2, $3, $4, $5, $6, 'APPROVAL_REQUIRED', $7, $2)`,
      [
        approvalTaskId,
        userId,
        organizationId,
        workspaceId,
        "E2E spend approval task",
        "Task waiting on third-party spend approval.",
        coworkerId,
      ],
    );
    await client.query(
      `INSERT INTO "shared"."task_spend_approval" (
         id, "updatedAt", "taskId", "coworkerId", "workspaceId",
         network, rail, "agentName", "quotedCents", reason, status, "expiresAt"
       ) VALUES ($1, NOW(), $2, $3, $4, 'mainnet', 'MASUMI_PAYMENT', 'E2E Scout', 250, 'APPROVE_EACH', 'PENDING', NOW() + interval '1 day')`,
      [approvalId, approvalTaskId, coworkerId, workspaceId],
    );

    const disputeTaskId = randomUUID();
    const eventId = randomUUID();
    const transactionId = randomUUID();
    const claimId = randomUUID();
    const unlockTime = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
    await client.query(
      `INSERT INTO "shared"."task" (
         id, "updatedAt", "ownerId", "organizationId", "workspaceId",
         name, description, status, "assigneeId", "creatorUserId"
       ) VALUES ($1, NOW(), $2, $3, $4, $5, $6, 'RUNNING', $7, $2)`,
      [
        disputeTaskId,
        userId,
        organizationId,
        workspaceId,
        "E2E dispute window task",
        "Task with an open Masumi payment dispute window.",
        coworkerId,
      ],
    );
    await client.query(
      `INSERT INTO "shared"."taskEvent" (
         id, "updatedAt", "taskId", status, "agentName", comment, cents,
         "coworkerId", network
       ) VALUES ($1, NOW(), $2, 'RUNNING', 'E2E Scout', 'Paid Masumi job.', 250, $3, 'mainnet')`,
      [eventId, disputeTaskId, coworkerId],
    );
    await client.query(
      `INSERT INTO "mainnet"."Transaction" (
         id, "updatedAt", amount, "userId", "organizationId",
         "coworkerId", "workspaceId", "taskId"
       ) VALUES ($1, NOW(), -2500000000000, $2, $3, $4, $5, $6)`,
      [
        transactionId,
        userId,
        organizationId,
        coworkerId,
        workspaceId,
        disputeTaskId,
      ],
    );
    await client.query(
      `INSERT INTO "mainnet"."task_payment_claim" (
         id, "updatedAt", network, "blockchainIdentifier", "purchasePayload",
         status, "taskEventId", "transactionId"
       ) VALUES ($1, NOW(), 'mainnet', $2, $3::jsonb, 'PURCHASED', $4, $5)`,
      [
        claimId,
        `e2e-chain-${claimId}`,
        JSON.stringify({
          unlockTime,
          externalDisputeUnlockTime: unlockTime + 7 * 24 * 60 * 60,
        }),
        eventId,
        transactionId,
      ],
    );

    await client.query("COMMIT");
    return { coworkerName, approvalTaskId, disputeTaskId };
  } finally {
    await client.end();
  }
}

/**
 * Seeds an idempotent whitelisted chat Coworker with example first prompts for
 * Playwright tests on a disposable database.
 */
export async function seedPlaywrightChatCoworker() {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const vendorId = "00000000-0000-4000-8000-0000000e2e01";
  const id = "e2e-hannah-coworker";
  const slug = "e2e-hannah-coworker";
  const name = "Hannah";
  const metadata = {
    profile: {
      examples: [
        "Draft a launch announcement for our new product",
        "Summarize this week's open feedback",
      ],
    },
  };
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO "shared"."vendor" (id, "updatedAt", name, slug)
       VALUES ($1, NOW(), 'E2E Vendor', 'e2e-vendor')
       ON CONFLICT DO NOTHING`,
      [vendorId],
    );
    await client.query(
      `INSERT INTO "shared"."coworker" (
         id, "updatedAt", slug, name, "isWhitelisted", capabilities, "vendorId", "baseURL", metadata
       ) VALUES ($1, NOW(), $2, $3, true, ARRAY['chat']::text[], $4, $5, $6::jsonb)
       ON CONFLICT (id) DO UPDATE SET "baseURL" = EXCLUDED."baseURL", metadata = EXCLUDED.metadata`,
      [
        id,
        slug,
        name,
        vendorId,
        "https://coworker.e2e.invalid",
        JSON.stringify(metadata),
      ],
    );
    await client.query("COMMIT");
    return { id, name };
  } finally {
    await client.end();
  }
}

/**
 * Seeds a Project in the user's Organization workspace with `NEEDS_APPROVAL`
 * Social posts (no time, no account) so bulk-approve journeys run without a
 * paid bot turn.
 *
 * @param {{ organizationId: string, ownerEmail: string, projectName?: string, texts?: string[] }} options
 */
export async function seedPlaywrightSocialDrafts({
  organizationId,
  ownerEmail,
  projectName = "E2E Social Launch",
  texts = [
    "First post waiting for approval in the launch plan.",
    "Second post waiting for approval in the launch plan.",
  ],
}) {
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query(
      `SELECT id FROM ${sharedTable("user")} WHERE email = $1 LIMIT 1`,
      [ownerEmail],
    );
    const userId = userResult.rows[0]?.id;
    if (!userId) {
      throw new Error(`No seeded user found for ${ownerEmail}`);
    }
    const workspaceResult = await client.query(
      `SELECT id FROM ${sharedTable("workspace")} WHERE "organizationId" = $1 LIMIT 1`,
      [organizationId],
    );
    const workspaceId = workspaceResult.rows[0]?.id;
    if (!workspaceId) {
      throw new Error(`No workspace found for organization ${organizationId}`);
    }
    const projectId = uuidv7();
    await client.query(
      `INSERT INTO ${sharedTable("project")} (
         id, "workspaceId", name, "createdAt", "updatedAt"
       ) VALUES ($1, $2, $3, NOW(), NOW())`,
      [projectId, workspaceId, projectName],
    );
    const postIds = [];
    for (const text of texts) {
      const postId = uuidv7();
      await client.query(
        `INSERT INTO "shared"."social_post" (
           id, "projectId", "workspaceId", provider, text, status,
           "creatorUserId", "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, 'x', $4, 'NEEDS_APPROVAL', $5, NOW(), NOW())`,
        [postId, projectId, workspaceId, text, userId],
      );
      postIds.push(postId);
    }
    await client.query("COMMIT");
    return { projectId, projectName, postIds };
  } finally {
    await client.end();
  }
}

/**
 * One completed free Job with the fixed catalog Agent, owned by the given
 * user in their personal Workspace. Ensures the catalog Agent exists first.
 *
 * @param {string} email
 */
export async function seedPlaywrightAgentJob(email) {
  await seedPlaywrightCatalogAgent();
  const databaseUrl = playwrightDatabaseUrl();
  const { default: pg } = await importFromCore("pg");
  const agentId = "e2e-catalog-agent";
  const jobId = uuidv7();
  const eventId = uuidv7();
  const agentJobId = `e2e-agent-job-${randomUUID()}`;
  const jobName = "E2E sample research job";
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query(
      `SELECT u.id AS "userId", w.id AS "workspaceId"
       FROM ${sharedTable("user")} u
       INNER JOIN ${sharedTable("workspace")} w ON w."userId" = u.id
       WHERE u.email = $1
       LIMIT 1`,
      [email],
    );
    const row = userResult.rows[0];
    if (!row) {
      throw new Error(`No user/personal workspace found for ${email}`);
    }
    await client.query(
      `INSERT INTO "mainnet"."Job" (
         id, "updatedAt", "ownerId", "creatorUserId", "agentId",
         "agentJobId", "jobType", name, "workspaceId"
       ) VALUES ($1, NOW(), $2, $2, $3, $4, 'FREE', $5, $6)`,
      [jobId, row.userId, agentId, agentJobId, jobName, row.workspaceId],
    );
    await client.query(
      `INSERT INTO "mainnet"."jobEvent" (
         id, "updatedAt", "jobId", status, result
       ) VALUES ($1, NOW(), $2, 'COMPLETED', 'Sample research summary for E2E.')`,
      [eventId, jobId],
    );
    await client.query("COMMIT");
    return { agentId, jobId, jobName };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

/**
 * The sign-up code Core stored for this address: a disposable stack sends no
 * email. Core keeps it encrypted with the auth secret (`storeOTP`).
 *
 * @param {string} email
 */
export async function readPlaywrightEmailCode(email) {
  const databaseUrl = playwrightDatabaseUrl();
  const [{ symmetricDecrypt }, { default: pg }] = await Promise.all([
    importFromCore("better-auth/crypto"),
    importFromCore("pg"),
  ]);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT value FROM "shared"."verification"
       WHERE identifier = $1 ORDER BY "createdAt" DESC LIMIT 1`,
      [`sign-in-otp-${email.toLowerCase()}`],
    );
    const value = rows[0]?.value;
    if (!value) return null;
    return symmetricDecrypt({
      key: process.env.BETTER_AUTH_SECRET,
      data: value.slice(0, value.lastIndexOf(":")),
    });
  } finally {
    await client.end();
  }
}

/**
 * The database to seed: the URL the caller passes (the provisioner), else the
 * environment's, which `with-db.mjs` sets from the provisioned URLs file.
 *
 * @param {string | undefined} passedUrl
 * @param {Record<string, string | undefined>} env
 * @returns {{ databaseUrl: string }}
 */
export function seedDatabase(passedUrl, env) {
  return {
    databaseUrl:
      passedUrl?.trim() ||
      env.DATABASE_URL_UNPOOLED?.trim() ||
      env.DATABASE_URL?.trim() ||
      "",
  };
}

/**
 * @param {{
 *   databaseUrl?: string, // a provisioned agent branch
 *   force?: boolean,
 *   localOnly?: boolean, // disposable local-stack DB, independent of this checkout's Neon branch
 * }} [options]
 */
export async function seedAuthFixtures(options = {}) {
  if (process.env.CLOUD_AGENT_DB_SKIP_FIXTURES === "1") {
    log("Skipping auth fixtures (CLOUD_AGENT_DB_SKIP_FIXTURES=1)");
    return { seeded: 0, skipped: true };
  }

  const state = options.localOnly ? null : await readState(REPO_ROOT);
  const { databaseUrl } = seedDatabase(options.databaseUrl, process.env);
  const force =
    options.force === true || process.env.CLOUD_AGENT_DB_FORCE === "1";

  assertAgentFixtureSafety({
    branchName: state?.branchName,
    databaseUrl,
    databaseUrlUnpooledHost: state?.databaseUrlUnpooledHost,
    force,
  });

  if (!AUTH_FIXTURES.some((fixture) => fixture.role === "admin")) {
    throw new Error(
      "Auth fixtures blocked: no admin fixture to record Preprod access changes as",
    );
  }

  const [{ hashPassword }, { default: pg }] = await Promise.all([
    importFromCore("better-auth/crypto"),
    importFromCore("pg"),
  ]);

  const passwordHash = await hashPassword(FIXTURE_PASSWORD);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query("BEGIN");
    const failedPersonalResets = [];
    /** @type {string | undefined} */
    let adminUserId;
    const setPreprod = (target, fixture) => {
      if (fixture.role === "admin") return;
      if (!adminUserId) {
        throw new Error(
          "Auth fixtures: the admin fixture must be seeded first",
        );
      }
      return setFixturePreprodAccess(
        client,
        target,
        fixtureWantsPreprod(fixture),
        adminUserId,
        sharedTable,
      );
    };
    for (const fixture of AUTH_FIXTURES) {
      const { userId, personalWorkspaceReset } = await upsertFixtureUser(
        client,
        fixture,
        passwordHash,
        sharedTable,
        networkSchemas,
      );
      if (fixture.role === "admin") adminUserId ??= userId;
      await setPreprod({ type: "user", id: userId }, fixture);
      if (personalWorkspaceReset === false) {
        failedPersonalResets.push(fixture.email);
      }
      const organization = fixture.organization;
      if (fixtureWantsOrganization(fixture) && organization) {
        const organizationId = await upsertFixtureOrganization(
          client,
          userId,
          organization,
          sharedTable,
        );
        await setPreprod({ type: "organization", id: organizationId }, fixture);
        log(
          `Auth fixture ready: ${fixture.email} (org ${organization.slug}=${organizationId})`,
        );
      } else {
        await clearUnwantedOrganizationMemberships(
          client,
          { userId },
          sharedTable,
        );
        log(
          `Auth fixture ready: ${fixture.email} (no personal workspace, no organization)`,
        );
      }
    }
    await client.query("COMMIT");
    throwIfZeroWorkspaceResetFailed(failedPersonalResets);
    return { seeded: AUTH_FIXTURES.length, skipped: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  try {
    const result = await seedAuthFixtures({
      localOnly: process.argv.includes("--local-only"),
    });
    if (!result.skipped) {
      log(
        `Seeded ${result.seeded} auth fixture(s); password: ${FIXTURE_PASSWORD}`,
      );
    }
  } catch (error) {
    console.error(
      `[agent-db] error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  await main();
}
