#!/usr/bin/env node
/**
 * Clear the Stripe customer, subscription and schedule ids on a Neon copy of
 * production. A copy carries live ids: a Stripe test key cannot use them, and
 * a live key on a copy can change real customers.
 *
 *   node scripts/agent-db/with-db.mjs -- pnpm db:clear:stripe
 *
 * Reads DATABASE_URL_UNPOOLED, NEON_API_KEY and NEON_PROJECT_ID. Before it
 * writes, Neon must confirm that the URL's host is the read-write endpoint of
 * an agent or preview branch that is neither default nor protected and whose
 * parent is the project's default branch. There is no override.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseNeonDatabaseUrl } from "../../packages/database/src/helpers/migrate-deploy-preflight.ts";
import { isAgentBranchName } from "./names.mjs";
import {
  neonFetch,
  neonSql,
  PREVIEW_BRANCH_PREFIX,
  readNeonConfig,
  renameBranch,
} from "./neon-api.mjs";

/**
 * A new or reset copy carries this suffix until its ids are cleared, so a run
 * that finds it later clears it before anything uses it.
 */
const STRIPE_PENDING_SUFFIX = "-stripe-pending";

/** @param {string} name */
export function stripePendingName(name) {
  return `${name}${STRIPE_PENDING_SUFFIX}`;
}

/**
 * A final name must never look pending, or one run's pending copy could be
 * another run's reused branch.
 * @param {string} name
 */
export function isStripePendingName(name) {
  return typeof name === "string" && name.endsWith(STRIPE_PENDING_SUFFIX);
}

// The Network layout keeps these tables in `shared` (PLACED_ENVS in
// scripts/ci/preview-resources.ts). One statement, so it clears all or nothing.
export const CLEAR_STRIPE_IDS_SQL = `WITH
  cleared_users AS (
    UPDATE "shared"."user" SET "stripeCustomerId" = NULL
    WHERE "stripeCustomerId" IS NOT NULL RETURNING 1
  ),
  cleared_organizations AS (
    UPDATE "shared"."organization" SET "stripeCustomerId" = NULL
    WHERE "stripeCustomerId" IS NOT NULL RETURNING 1
  ),
  cleared_subscriptions AS (
    UPDATE "shared"."subscription"
    SET "stripeCustomerId" = NULL, "stripeSubscriptionId" = NULL, "stripeScheduleId" = NULL
    WHERE "stripeCustomerId" IS NOT NULL OR "stripeSubscriptionId" IS NOT NULL OR "stripeScheduleId" IS NOT NULL
    RETURNING 1
  )
SELECT
  (SELECT count(*) FROM cleared_users)::int AS users,
  (SELECT count(*) FROM cleared_organizations)::int AS organizations,
  (SELECT count(*) FROM cleared_subscriptions)::int AS subscriptions`;

function refuse(reason) {
  throw new Error(`Stripe id clearing refused: ${reason}`);
}

/**
 * Ask Neon which branch owns the URL's host and return it when it is a
 * disposable copy of the project's default branch. `expected` pins the id
 * and current name a caller is about to clear. Throws on anything else,
 * including a Neon error, always before any write.
 * @param {import("./neon-api.mjs").NeonConfig} config
 * @param {string} databaseUrl direct (unpooled) URL
 * @param {{ id: string, name: string }} [expected]
 */
export async function assertStripeClearTarget(config, databaseUrl, expected) {
  const url = parseNeonDatabaseUrl(databaseUrl);
  if (!url || url.error || url.hostname !== url.endpointHost) {
    refuse("the database URL is not the direct URL of a Neon branch");
  }
  const body = await neonFetch(
    config,
    `/projects/${config.projectId}/endpoints`,
  );
  const owners = Array.isArray(body?.endpoints)
    ? body.endpoints.filter(
        (endpoint) =>
          typeof endpoint?.host === "string" &&
          endpoint.host.toLowerCase() === url.hostname,
      )
    : [];
  if (owners.length !== 1) {
    refuse("Neon lists no single endpoint with the database URL's host");
  }
  const [endpoint] = owners;
  if (endpoint.type !== "read_write" || !endpoint.branch_id) {
    refuse("the database URL's endpoint is not a branch's read-write endpoint");
  }
  const branch = (
    await neonFetch(
      config,
      `/projects/${config.projectId}/branches/${endpoint.branch_id}`,
    )
  )?.branch;
  if (branch?.id !== endpoint.branch_id) {
    refuse("Neon did not return the endpoint's branch");
  }
  if (
    !isAgentBranchName(branch.name) &&
    !branch.name?.startsWith(PREVIEW_BRANCH_PREFIX)
  ) {
    refuse(`"${branch.name}" is not an agent or preview branch`);
  }
  if (branch.default !== false || branch.protected !== false) {
    refuse(`"${branch.name}" is not known to be unprotected and not default`);
  }
  if (!branch.parent_id) {
    refuse(`"${branch.name}" has no parent, so it is not a copy`);
  }
  // A name another run already finalized is in use: clearing it now would
  // drop ids written since.
  if (
    expected &&
    (branch.id !== expected.id || branch.name !== expected.name)
  ) {
    refuse(
      `the database URL belongs to "${branch.name}", not to "${expected.name}"`,
    );
  }
  // Provenance: only a direct copy of the default (production) branch.
  const parent = (
    await neonFetch(
      config,
      `/projects/${config.projectId}/branches/${branch.parent_id}`,
    )
  )?.branch;
  if (parent?.id !== branch.parent_id || parent.default !== true) {
    refuse(`"${branch.name}" is not a copy of the default branch`);
  }
  return branch;
}

/**
 * The shared step: check the target with Neon, then clear every stored Stripe
 * customer, subscription and schedule id. Nothing else changes.
 * @param {import("./neon-api.mjs").NeonConfig} config
 * @param {string} databaseUrl direct (unpooled) URL
 */
export async function clearStripeIds(config, databaseUrl, expected) {
  const branch = await assertStripeClearTarget(config, databaseUrl, expected);
  const [row] = await neonSql(databaseUrl, CLEAR_STRIPE_IDS_SQL, [], {
    fetchImpl: config.fetchImpl,
    label: "Clearing Stripe ids",
  });
  const counts = {
    users: row?.users,
    organizations: row?.organizations,
    subscriptions: row?.subscriptions,
  };
  if (!Object.values(counts).every(Number.isInteger)) {
    throw new Error("Clearing Stripe ids returned an unexpected response");
  }
  return { branch, ...counts };
}

/**
 * Clear a pending copy, then give it its final name. Only a cleared copy
 * carries the final name, so a failure here leaves the copy unused and the
 * next run that finds the pending name clears it.
 * @param {import("./neon-api.mjs").NeonConfig} config
 * @param {{ id: string, name: string }} branch
 * @param {string} databaseUrl direct (unpooled) URL of `branch`
 * @param {string} name final name
 */
export async function clearPendingBranch(config, branch, databaseUrl, name) {
  const pendingName = stripePendingName(name);
  if (branch.name !== pendingName) {
    refuse(`"${branch.name}" is not the pending copy of "${name}"`);
  }
  // Neon must still call it pending with this id when the SQL is sent.
  const result = await clearStripeIds(config, databaseUrl, {
    id: branch.id,
    name: pendingName,
  });
  await renameBranch(config, branch.id, name);
  return result;
}

export async function main(env = process.env) {
  const config = readNeonConfig(env);
  if (!config) {
    throw new Error(
      "NEON_API_KEY and NEON_PROJECT_ID are required: Neon must confirm the branch before anything is cleared",
    );
  }
  const databaseUrl = env.DATABASE_URL_UNPOOLED?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL_UNPOOLED is unset. Run node scripts/agent-db/with-db.mjs -- pnpm db:clear:stripe",
    );
  }
  const result = await clearStripeIds(config, databaseUrl);
  console.log(
    `[agent-db] Cleared Stripe ids on ${result.branch.name}: ${result.users} users, ${result.organizations} organizations, ${result.subscriptions} subscriptions`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch (error) {
    console.error(
      `[agent-db] error: ${error instanceof Error ? error.message : error}`,
    );
    process.exitCode = 1;
  }
}
