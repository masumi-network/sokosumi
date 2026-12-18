#!/usr/bin/env node
/**
 * `/reset-db mainnet` or `/reset-db all` on a pull request replaces the PR's
 * Neon preview branch (`preview/gh-<repo-id>-pr-<number>`) with a new copy of
 * its parent whose Stripe ids are cleared, then redeploys Core so its Vercel
 * build runs `prisma migrate deploy` on the clean branch. Use it after
 * renaming a migration that the preview database already applied.
 * `/deploy <networks> --reset-db` does the same reset, then deploys like
 * `/deploy`, without the CMO.XYZ website (it has no database).
 *
 *   node scripts/ci/preview-db-reset.mjs    # `reset-db` job in preview-deploy.yml
 */

import {
  clearStripeIds,
  stripePendingName,
} from "../agent-db/clear-stripe-ids.mjs";
import {
  assertBranchConnectionUrls,
  assertPreviewBranchResettable,
  createBranch,
  deleteBranch,
  findBranchByName,
  getBranchConnectionUrls,
  isNeonBusy,
  isUnknownNeonOutcome,
  neonErrorReason,
  renameBranch,
  retryWhileLocked,
  waitForOperations,
} from "../agent-db/neon-api.mjs";
import {
  PLACED_PREVIEW_CORE_FAILURE_HINT,
  PREVIEW_TTL_MS,
  preparePreviewResources,
  previewBranchName,
  readPreviewNeonConfigs,
} from "./preview-resources.ts";
import {
  BASE_PREVIEW_APPS,
  commentCommandOptions,
  DEPLOY_EXAMPLES,
  deployTargets,
  isMainModule,
  parseNetworkCommand,
  previewGitSource,
  readActionsContext,
  runPreviewDeployComment,
  runPullRequestCommand,
  settlePreviewDeployments,
  summarizeCliDeployResult,
  usageMessage,
  VERCEL_TEAM_ID,
} from "./vercel-deploy.mjs";

// Node's fetch can wait 300 seconds for a response. A hung request would
// then run the job into its timeout, and no reply would post.
const REQUEST_TIMEOUT_MS = 30_000;

/** `fetchImpl` with a REQUEST_TIMEOUT_MS limit on every request. */
export function withRequestTimeout(fetchImpl) {
  return (url, init) =>
    fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
}

export const RESET_DB_FLAG = "--reset-db";

/**
 * The comment's first line without `--reset-db`, or null when that line is
 * not a `/deploy` command with the flag. Commands read only the first line.
 */
export function stripResetDbFlag(body) {
  // trim() also drops a leading byte order mark.
  const text = String(body ?? "");
  const end = text.search(/\r?\n/);
  const tokens = (end === -1 ? text : text.slice(0, end)).trim().split(/\s+/);
  const kept = tokens.filter((token) => token.toLowerCase() !== RESET_DB_FLAG);
  if (tokens[0].toLowerCase() !== "/deploy" || kept.length === tokens.length) {
    return null;
  }
  return kept.join(" ");
}

/**
 * Every `/reset-db` command the replies print. The usage text and the retry
 * sentences are built from this list, and a test runs each entry through
 * `parseNetworkCommand`.
 */
export const RESET_DB_EXAMPLES = { run: "/reset-db" };

export function resetUsageMessage() {
  const { run } = RESET_DB_EXAMPLES;
  return [
    `Usage: \`${run}\``,
    "",
    `\`${run}\``,
    `\`mainnet\` and \`all\` are still accepted after the command and mean the same.`,
    "",
    "The old Preprod is frozen: a command that names `preprod` resets nothing there.",
    "",
    `Resets this PR's Neon preview branch (\`preview/gh-<repo-id>-pr-<number>\`) to a copy of its parent, then redeploys Core for the named network(s). The build applies every migration the parent lacks, this PR's included. Data written only to that preview database is lost.`,
  ].join("\n");
}

/** The error's message as a sentence that ends with one period. */
function errorSentence(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.endsWith(".") ? message : `${message}.`;
}

/** The error sentence, labelled with the network it came from. */
function networkError(network, error) {
  return `${network}: ${errorSentence(error)}`;
}

/**
 * Run one Neon step. Its error names the step and leaves out the request
 * path, because the reply is a public PR comment. It keeps the status that
 * tells whether Neon acted.
 */
async function neonStep(step, request) {
  try {
    return await request();
  } catch (error) {
    throw Object.assign(
      new Error(`${step} failed: ${neonErrorReason(error)}`),
      { status: error?.status },
    );
  }
}

/** Delete a branch and wait until Neon has removed it. */
async function deleteAndWait(neon, branch, sleep) {
  assertPreviewBranchResettable(branch);
  const deleted = await retryWhileLocked(() => deleteBranch(neon, branch.id), {
    sleep,
  });
  await waitForOperations(neon, deleted?.operations ?? [], { sleep });
}

/**
 * Replace `name` with a new copy of its parent whose Stripe ids are cleared.
 * The copy stays under its pending name, which no deployment uses, until the
 * clear succeeds; `onSwap` runs just before the old branch is deleted.
 */
async function replaceWithClearedCopy(neon, name, { sleep, onSwap }) {
  const pendingName = stripePendingName(name);
  const [current, stale] = await neonStep("the branch lookup", () =>
    Promise.all([
      findBranchByName(neon, name),
      findBranchByName(neon, pendingName),
    ]),
  );
  for (const branch of [current, stale]) {
    if (branch) assertPreviewBranchResettable(branch);
  }
  const parentId = current?.parent_id ?? stale?.parent_id;
  if (!parentId) {
    throw new Error(`No Neon branch \`${name}\` in the preview project`);
  }
  // A pending copy left by an earlier run is older than the parent now.
  if (stale) {
    await neonStep("removing the earlier pending copy", () =>
      deleteAndWait(neon, stale, sleep),
    );
  }
  const copy = await neonStep("creating the new copy", async () => {
    const created = await retryWhileLocked(
      () =>
        createBranch(neon, {
          name: pendingName,
          parentId,
          expiresAt: new Date(Date.now() + PREVIEW_TTL_MS).toISOString(),
        }),
      { sleep },
    );
    await waitForOperations(neon, created?.operations ?? [], { sleep });
    return created?.branch;
  });
  if (!copy?.id || copy.name !== pendingName) {
    throw new Error("Neon did not return the new copy");
  }
  await neonStep("clearing the Stripe ids", async () => {
    const urls = await getBranchConnectionUrls(neon, copy.id);
    await assertBranchConnectionUrls(neon, copy, urls);
    await clearStripeIds(neon, urls.databaseUrlUnpooled, {
      id: copy.id,
      name: pendingName,
    });
  });
  onSwap();
  if (current) {
    await neonStep("removing the old branch", () =>
      deleteAndWait(neon, current, sleep),
    );
  }
  await neonStep("naming the new copy", () =>
    retryWhileLocked(() => renameBranch(neon, copy.id, name), { sleep }),
  );
}

/** The `/reset-db` command: reset, then redeploy Core only. */
const RESET_DB_COMMAND = {
  name: "/reset-db",
  subject: "`/reset-db`",
  apps: ["core"],
  redeploy: "Core redeploy",
  deployed: "redeployed Core",
  retry: RESET_DB_EXAMPLES.run,
};

/**
 * `/deploy --reset-db`: reset, then deploy like `/deploy` (CMO too on mainnet).
 * The static CMO.XYZ website uses no database, so a reset never rebuilds it.
 */
const DEPLOY_RESET_COMMAND = {
  name: "/deploy",
  subject: "Preview deploy",
  apps: BASE_PREVIEW_APPS,
  redeploy: "preview deploy",
  deployed: "deployed the previews",
  retry: DEPLOY_EXAMPLES.reset,
};

export function runPreviewDbResetComment(options) {
  return runResetCommand(options, RESET_DB_COMMAND, resetUsageMessage());
}

/**
 * Run `/deploy <networks> --reset-db`. The workflow sends a `/deploy` comment
 * here whenever its body holds the flag, so a comment with the flag on a
 * later line runs a plain `/deploy`.
 */
export function runDeployWithResetComment(options) {
  const commentBody = stripResetDbFlag(options.commentBody);
  if (commentBody === null) {
    return runPreviewDeployComment(options);
  }
  return runResetCommand(
    { ...options, commentBody },
    DEPLOY_RESET_COMMAND,
    usageMessage(),
  );
}

/** The `reset-db` job's entry: `/deploy` comments and `/reset-db` comments. */
export function runResetDbJobComment(options) {
  return parseNetworkCommand(options.commentBody, "/deploy").kind === "ignore"
    ? runPreviewDbResetComment(options)
    : runDeployWithResetComment(options);
}

async function runResetCommand(options, command, usage) {
  const {
    repoId,
    vercelToken,
    teamId = VERCEL_TEAM_ID,
    fetchImpl = globalThis.fetch,
    neonEnv = process.env,
    neonFetchImpl,
    sleep,
    createDeployment,
    pollDeployment,
  } = options;

  return runPullRequestCommand(options, {
    name: command.name,
    subject: command.subject,
    action: "reset preview databases",
    usage,
    run: async ({ networks, pullRequest, comment, react }) => {
      const branchName = previewBranchName({
        repoId: repoId ?? pullRequest.base.repo.id,
        pullNumber: pullRequest.number,
      });
      const fetchWithTimeout = withRequestTimeout(
        neonFetchImpl ?? globalThis.fetch,
      );

      const prepare = () =>
        (options.prepareResources ?? preparePreviewResources)(
          {
            ...options,
            repoId: repoId ?? pullRequest.base.repo.id,
            pullNumber: pullRequest.number,
            ref: pullRequest.head.ref,
            vercelToken,
            teamId,
          },
          deployTargets(networks, ["core"]),
        );

      // Check every network before resetting any, so a failure on the second
      // network cannot leave the first one reset.
      const targets = [];
      let checking;
      let prepared;
      try {
        for (const { network, config } of readPreviewNeonConfigs(
          neonEnv,
          networks,
        )) {
          checking = network;
          const neon = { ...config, fetchImpl: fetchWithTimeout };
          // A pending name is a reset or create that has not cleared yet.
          const branch = await neonStep("the branch lookup", async () => {
            return (
              (await findBranchByName(neon, branchName)) ??
              (await findBranchByName(neon, stripePendingName(branchName)))
            );
          });
          if (!branch) {
            throw new Error(
              `No Neon branch \`${branchName}\` in the preview project. Comment ${DEPLOY_EXAMPLES.run} to create it`,
            );
          }
          assertPreviewBranchResettable(branch);
          targets.push({ network, neon, branch });
        }
        prepared = await prepare();
      } catch (error) {
        // A missing key or project id fails before any network is checked,
        // and its variable name already says which network.
        const sentence = checking
          ? networkError(checking, error)
          : errorSentence(error);
        throw new Error(`${sentence} Nothing was reset.`);
      }

      // A reset never touches the branch in use. It builds a new copy of the
      // parent under the pending name, clears its Stripe ids, and only then
      // deletes the old branch and gives the copy its name, so no deployment
      // can reach uncleared data and a failure before the swap leaves the old
      // branch as it was. Networks in `reset` finished; the one that failed
      // may be past `swapping`, when its old branch can already be gone.
      const reset = [];
      let swapping = false;
      try {
        for (const { network, neon } of targets) {
          swapping = false;
          await replaceWithClearedCopy(neon, branchName, {
            sleep,
            onSwap: () => {
              swapping = true;
            },
          });
          reset.push(network);
        }
      } catch (error) {
        const [failed, ...untried] = targets
          .slice(reset.length)
          .map(({ network }) => network);
        const notes = [networkError(failed, error)];
        if (reset.length > 0) {
          notes.push(
            `\`${branchName}\` was reset on ${reset.join(", ")} without a ${command.redeploy}. Comment \`${DEPLOY_EXAMPLES.run}\` to run the migrations.`,
          );
        }
        const busy = !swapping && isNeonBusy(error);
        if (swapping) {
          notes.push(
            `The new copy on ${failed} is cleared, but \`${branchName}\` may have no database until the swap finishes.`,
          );
        } else if (busy) {
          notes.push(
            `Neon was busy, and \`${branchName}\` on ${failed} keeps its data.`,
          );
        } else {
          notes.push(`\`${branchName}\` on ${failed} keeps its data.`);
        }
        if (reset.length === 0 && !swapping) {
          notes.push("Nothing was reset.");
        } else if (untried.length > 0) {
          notes.push(`The reset on ${untried.join(", ")} did not start.`);
        }
        // A refusal repeats until its cause changes, for example a branch
        // with children.
        const retry = `\`${command.retry}\``;
        notes.push(
          swapping || busy || isUnknownNeonOutcome(error)
            ? `Comment ${retry} to try again.`
            : `Comment ${retry} once the cause is fixed.`,
        );
        throw new Error(notes.join(" "));
      }

      // The new branches have new connection strings.
      try {
        prepared = await prepare();
      } catch (error) {
        throw new Error(
          `\`${branchName}\` was reset on ${networks.join(", ")}, but saving its preview database variables failed: ${errorSentence(error)} Comment \`${DEPLOY_EXAMPLES.run}\` to save them and deploy.`,
        );
      }

      let deployments;
      try {
        ({ deployments } = await settlePreviewDeployments({
          networks,
          apps: command.apps,
          git: previewGitSource(pullRequest, repoId),
          vercelToken,
          teamId,
          fetchImpl,
          createDeployment,
          pollDeployment,
        }));
      } catch (error) {
        // A failed build names its networks and apps. A failed Vercel
        // request does not, so every network may lack its migrations. The
        // retry names no network, so only the failed apps decide the advice.
        const next =
          error?.apps?.includes("core") === false
            ? `Core ran the migrations. Comment \`${DEPLOY_EXAMPLES.run}\` to deploy again.`
            : `If the migration step failed in the build log, fix the migration first. Then comment \`${DEPLOY_EXAMPLES.run}\` to run the migrations.`;
        const hint =
          prepared?.placed && error?.apps?.includes("core")
            ? ` ${PLACED_PREVIEW_CORE_FAILURE_HINT}`
            : "";
        throw new Error(
          `\`${branchName}\` was reset on ${networks.join(", ")}, but the ${command.redeploy} failed: ${errorSentence(error)} ${next}${hint}`,
        );
      }

      // The work is done, so a failed reply or reaction must not become a
      // "failed" reply that invites a second reset.
      try {
        await comment(
          `Reset \`${branchName}\` to its parent on ${networks.join(", ")} and ${command.deployed}. If the migration step failed in the build log, fix the migration first.`,
        );
      } catch (error) {
        console.warn(`Success reply failed: ${errorSentence(error)}`);
      }
      try {
        await react("rocket");
      } catch (error) {
        console.warn(`Rocket reaction failed: ${errorSentence(error)}`);
      }
      return { kind: "reset", branchName, deployments };
    },
  });
}

async function cliResetDb(env = process.env) {
  const { event, ...context } = await readActionsContext(env);
  const result = await runResetDbJobComment(
    commentCommandOptions(event, { ...context, neonEnv: env }),
  );
  console.log(JSON.stringify(summarizeCliDeployResult(result)));
}

if (isMainModule(import.meta.url)) {
  await cliResetDb();
}
