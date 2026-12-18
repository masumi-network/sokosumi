#!/usr/bin/env node
/**
 * Provision an ephemeral Neon branch for this Cloud agent run.
 *
 * Forks from NEON_PARENT_BRANCH (default: main), never from another agent branch.
 * Sets expires_at to now+72h. A new copy clears its Stripe ids before it gets
 * its final name. Writes DATABASE_URL / DATABASE_URL_UNPOOLED and applies
 * pending Prisma migrations.
 *
 * Required secrets (Cursor Cloud Runtime Secrets / GitHub Actions):
 *   NEON_API_KEY, NEON_PROJECT_ID
 * Optional:
 *   NEON_PARENT_BRANCH (default main)
 *   NEON_DATABASE_NAME (default neondb)
 *   NEON_ROLE_NAME (default neondb_owner)
 *   CLOUD_AGENT_RUN_ID (override agent id; default CURSOR_CONVERSATION_ID)
 *   CLOUD_AGENT_DB_FORCE=1 (run outside Cursor agent; `pnpm db:up` sets it)
 *   CLOUD_AGENT_DB_SKIP_MIGRATE=1
 */

import { spawnSync } from "node:child_process";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  injectShellRc,
  patchAppEnvFiles,
  removeLegacyState,
  writeEnvFile,
  writeState,
} from "./apply-env.mjs";
import { assertAgentBranchSafety } from "./assert-agent-database.mjs";
import {
  clearPendingBranch,
  isStripePendingName,
  stripePendingName,
} from "./clear-stripe-ids.mjs";
import {
  agentBranchName,
  expiresAtIso,
  isAgentBranchName,
  isAgentRunId,
} from "./names.mjs";
import {
  assertBranchConnectionUrls,
  branchPlaced,
  createBranch,
  deleteBranch,
  findBranchByName,
  getBranchConnectionUrls,
  previewParentDigest,
  readNeonConfig,
  readWriteEndpointHost,
  refreshBranchExpiration,
  resolveParentBranch,
} from "./neon-api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function log(message) {
  console.log(`[agent-db] ${message}`);
}

function warn(message) {
  console.warn(`[agent-db] ${message}`);
}

function fail(message) {
  console.error(`[agent-db] error: ${message}`);
  process.exitCode = 1;
}

function resolveAgentId(env = process.env) {
  const explicit =
    env.CLOUD_AGENT_RUN_ID?.trim() || env.CURSOR_CONVERSATION_ID?.trim();
  if (explicit && isAgentRunId(explicit)) return explicit.toLowerCase();
  if (explicit) return explicit.trim();
  return null;
}

function shouldProvision(env = process.env) {
  if (env.CLOUD_AGENT_DB_FORCE === "1") return true;
  return env.CURSOR_AGENT === "1";
}

// A copy is created under its pending name and gets `branchName` only once
// its Stripe ids are cleared, so `pending` means "clear before use".
async function ensureBranch(config, branchName, parent) {
  const existing = await findBranchByName(config, branchName);
  if (existing) {
    return { branch: existing, reused: true, pending: false };
  }
  const pendingName = stripePendingName(branchName);
  const leftover = await findBranchByName(config, pendingName);
  if (leftover) {
    log(`Resuming ${pendingName}: its Stripe ids were never cleared`);
    return { branch: leftover, reused: true, pending: true };
  }

  log(
    `Creating branch ${pendingName} from parent ${parent.name} (${parent.id})`,
  );

  let created;
  try {
    created = await createBranch(config, {
      name: pendingName,
      parentId: parent.id,
      expiresAt: expiresAtIso(),
    });
  } catch (error) {
    // Race: another provision created the same name
    // @ts-expect-error status from neonFetch
    if (error.status === 409 || /already exists/i.test(error.message)) {
      const raced = await findBranchByName(config, pendingName);
      if (raced) {
        return { branch: raced, reused: true, pending: true };
      }
    }
    throw error;
  }

  if (!created?.branch?.id) {
    throw new Error("Neon create branch response missing branch.id");
  }

  return { branch: created.branch, reused: false, pending: true };
}

export async function provisionAgentBranch(config, branchName) {
  if (isStripePendingName(branchName)) {
    throw new Error(
      `agent branch name ${branchName} ends like a pending copy. Use another CLOUD_AGENT_RUN_ID.`,
    );
  }
  const parent = await resolveParentBranch(config, isAgentBranchName);
  const { branch, reused, pending } = await ensureBranch(
    config,
    branchName,
    parent,
  );
  const expectedName = pending ? stripePendingName(branchName) : branchName;
  let urls;
  try {
    urls = await getBranchConnectionUrls(config, branch.id);
  } catch (error) {
    if (!reused) {
      try {
        assertAgentBranchSafety(branch, expectedName, parent.id);
        warn(`Connection URI failed; deleting orphan branch ${expectedName}`);
        await deleteBranch(config, branch.id);
      } catch (cleanupError) {
        warn(`Failed to delete orphan branch: ${cleanupError.message}`);
      }
    }
    throw error;
  }

  assertAgentBranchSafety(branch, expectedName, parent.id);
  const databaseUrlUnpooledHost = await assertBranchConnectionUrls(
    config,
    branch,
    urls,
  );
  if (pending) {
    // A failure leaves the pending name, so the next provision clears again.
    const cleared = await clearPendingBranch(
      config,
      branch,
      urls.databaseUrlUnpooled,
      branchName,
    );
    log(
      `Cleared Stripe ids (${cleared.users} users, ${cleared.organizations} organizations, ${cleared.subscriptions} subscriptions); renamed to ${branchName}`,
    );
  }
  if (reused) {
    log(`Reusing branch ${branchName} (${branch.id}); refreshing TTL`);
    await refreshBranchExpiration(config, branch.id, {
      expiresAt: expiresAtIso(),
    });
  }
  return { branchId: branch.id, reused, urls, databaseUrlUnpooledHost };
}

/** @param {{ databaseUrl: string, databaseUrlUnpooled: string }} urls */
export function runMigrations(urls, spawn = spawnSync, parentDigest) {
  if (process.env.CLOUD_AGENT_DB_SKIP_MIGRATE === "1") {
    log("Skipping migrations (CLOUD_AGENT_DB_SKIP_MIGRATE=1)");
    return;
  }

  log("Generating Prisma client");
  const generated = spawn("pnpm", ["prisma:generate"], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH },
    stdio: "inherit",
    shell: false,
  });
  if (generated.status !== 0) {
    throw new Error(`prisma:generate exited with code ${generated.status}`);
  }

  log("Applying pending Prisma migrations");
  const args = [
    "exec",
    "tsx",
    "packages/database/scripts/network-deploy/migrate-deploy-network.ts",
  ];
  const result = spawn("pnpm", args, {
    cwd: REPO_ROOT,
    env: {
      DATABASE_URL: urls.databaseUrl,
      DATABASE_URL_UNPOOLED: urls.databaseUrlUnpooled,
      DATABASE_SCHEMA_SHARED: "shared",
      DATABASE_SCHEMA_MAINNET: "mainnet",
      DATABASE_SCHEMA_PREPROD: "preprod",
      NETWORK_PREPROD_ENABLED: "false",
      NETWORK_PREVIEW_PARENT_DIGEST: parentDigest,
      PATH: process.env.PATH,
    },
    stdio: "inherit",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(
      `the guarded deploy (prisma:deploy:network) exited with code ${result.status}`,
    );
  }
}

export async function main() {
  if (!shouldProvision()) {
    log("Not a Cloud agent run (CURSOR_AGENT!=1); skipping provision");
    return;
  }

  const config = readNeonConfig();
  if (!config) {
    warn(
      "NEON_API_KEY / NEON_PROJECT_ID unset — skip agent DB provision. " +
        "Add them as Cursor Cloud secrets (see docs/agents/agent-database.md).",
    );
    return;
  }

  const agentId = resolveAgentId();
  if (!agentId) {
    fail(
      "CURSOR_CONVERSATION_ID / CLOUD_AGENT_RUN_ID missing; cannot name agent branch",
    );
    return;
  }

  if (!isAgentRunId(agentId)) {
    warn(
      `Agent id "${agentId}" is non-standard; proceeding with sanitized branch name`,
    );
  }

  const branchName = agentBranchName(agentId);
  if (!isAgentBranchName(branchName)) {
    fail(`Internal error: invalid agent branch name ${branchName}`);
    return;
  }

  try {
    const { branchId, reused, urls, databaseUrlUnpooledHost } =
      await provisionAgentBranch(config, branchName);
    // A branch copied before the Network switch holds the old layout, which nothing on this checkout builds on.
    if (!(await branchPlaced(urls.databaseUrlUnpooled))) {
      throw new Error(
        "this Neon branch is a copy from before the Network switch. For an agent database run pnpm db:down --force, then pnpm db:up.",
      );
    }
    await access(
      path.join(REPO_ROOT, "packages/database/network-migrations/source.json"),
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      throw new Error(
        "this Neon branch is a copy of production after the Network switch, and this checkout is older than the switch. Merge origin/main once the switch has merged, then run pnpm db:down --force and pnpm db:up. Until then, use the local database.",
      );
    });
    const parentDigest = previewParentDigest(
      await readWriteEndpointHost(
        config,
        await resolveParentBranch(config, isAgentBranchName),
      ),
    );

    const state = {
      agentId,
      branchName,
      branchId,
      parentBranchName: config.parentBranchName,
      projectId: config.projectId,
      databaseUrlHost: safeHost(urls.databaseUrl),
      databaseUrlUnpooledHost,
      provisionedAt: new Date().toISOString(),
      expiresAt: expiresAtIso(),
      reused,
    };

    await writeState(REPO_ROOT, state);
    await writeEnvFile(REPO_ROOT, urls);
    await removeLegacyState(REPO_ROOT);
    await patchAppEnvFiles(REPO_ROOT, urls);

    // Cursor VMs hold one checkout. Elsewhere real env vars beat `.env`, so
    // an rc block would point every worktree's shell at this checkout.
    if (process.env.CURSOR_AGENT === "1") {
      const home = os.homedir();
      await injectShellRc(path.join(home, ".bashrc"), REPO_ROOT);
      await injectShellRc(path.join(home, ".profile"), REPO_ROOT);
    }

    runMigrations(urls, spawnSync, parentDigest);
    await runAuthFixtures(urls.databaseUrlUnpooled);

    log(
      `Ready: branch ${branchName} (${branchId})` +
        (reused ? " [reused]" : " [created]"),
    );
    log("Use: node scripts/agent-db/with-db.mjs -- <command>");
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Upsert known login users on the agent branch only.
 * @param {string} databaseUrl
 */
async function runAuthFixtures(databaseUrl) {
  if (process.env.CLOUD_AGENT_DB_SKIP_FIXTURES === "1") {
    log("Skipping auth fixtures (CLOUD_AGENT_DB_SKIP_FIXTURES=1)");
    return;
  }

  log("Seeding guarded auth fixtures");
  const { seedAuthFixtures } = await import("./seed-auth-fixtures.mjs");
  const result = await seedAuthFixtures({ databaseUrl });
  if (!result.skipped) {
    log(
      `Auth fixtures ready (${result.seeded}); see docs/agents/agent-database.md`,
    );
  }
}

/**
 * @param {string} url
 */
function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  await main();
}
