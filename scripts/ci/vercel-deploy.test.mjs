import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";
import {
  RESET_DB_EXAMPLES,
  RESET_DB_FLAG,
  resetUsageMessage,
  stripResetDbFlag,
} from "./preview-db-reset.mjs";
import {
  changesVercelConfig,
  createGitDeployment,
  DEPLOY_EXAMPLES,
  deleteForkPreviewBranch,
  deployTargets,
  FORCE_FLAG,
  FORK_PREVIEW_COMMENT_MARKER,
  forcedPreviewMessage,
  forkPreviewCommentBody,
  GITHUB_PR_FILES_LIMIT,
  hasPreviewRelevantChanges,
  isPreviewRelevantPath,
  isTruncatedFileList,
  isWritePermission,
  listPullRequestFiles,
  noPreviewChangesMessage,
  parseNetworkCommand,
  pointForkPreviewBranch,
  pollDeploymentUntilSettled,
  preprodFrozenMessage,
  previewApps,
  previewUrl,
  readActionsContext,
  runPreviewDeployComment,
  runPreviewFromGithubEvent,
  settlePreviewDeployments,
  summarizeCliDeployResult,
  upsertForkPreviewComment,
  usageMessage,
  VERCEL_PROJECTS,
  VERCEL_TEAM_ID,
} from "./vercel-deploy.mjs";

const FORK_SHA = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const STALE_SHA = "b".repeat(40);

const GIT_DEPLOYMENT_ENABLED = {
  "*": false,
  "**": false,
  main: true,
};

const repoRoot = path.resolve(import.meta.dirname, "../..");

function jobBlock(yaml, jobId) {
  const match = yaml.match(
    new RegExp(`(?:^|\\n)  ${jobId}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z]|$)`),
  );
  assert.ok(match, `missing job ${jobId}`);
  return match[0];
}

function checkoutStep(jobYaml, jobId) {
  const afterName = jobYaml.split(/- name: Checkout repository\n/)[1];
  assert.ok(afterName, `${jobId} missing Checkout repository step`);
  return afterName.split(/\n      - name:/)[0];
}

describe("parseNetworkCommand /deploy", () => {
  it("ignores comments that are not a leading /deploy command", () => {
    assert.deepEqual(parseNetworkCommand("please deploy this", "/deploy"), {
      kind: "ignore",
    });
    assert.deepEqual(
      parseNetworkCommand("please\n/deploy mainnet", "/deploy"),
      {
        kind: "ignore",
      },
    );
    assert.deepEqual(parseNetworkCommand("/deploy-mainnet", "/deploy"), {
      kind: "ignore",
    });
    assert.deepEqual(parseNetworkCommand("", "/deploy"), { kind: "ignore" });
  });

  it("takes no network word to mean mainnet", () => {
    assert.deepEqual(parseNetworkCommand("/deploy", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("  /deploy  \nthanks", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
  });

  it("returns usage for unknown or extra tokens", () => {
    assert.deepEqual(parseNetworkCommand("/deploy both", "/deploy"), {
      kind: "usage",
    });
    assert.deepEqual(parseNetworkCommand("/deploy mainnet please", "/deploy"), {
      kind: "usage",
    });
    assert.deepEqual(parseNetworkCommand("/deploy staging", "/deploy"), {
      kind: "usage",
    });
    // The plain /deploy job never deploys a `--reset-db` comment without the
    // reset.
    assert.deepEqual(parseNetworkCommand("/deploy all --reset-db", "/deploy"), {
      kind: "usage",
    });
    assert.deepEqual(parseNetworkCommand("/deploy all mainnet", "/deploy"), {
      kind: "usage",
    });
    assert.deepEqual(parseNetworkCommand("/deploy all preprod", "/deploy"), {
      kind: "usage",
    });
  });

  it("parses one or both networks from the first line", () => {
    assert.deepEqual(parseNetworkCommand("/deploy mainnet", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("/deploy preprod", "/deploy"), {
      kind: "run",
      networks: ["preprod"],
      sha: null,
    });
    assert.deepEqual(
      parseNetworkCommand("/deploy mainnet preprod", "/deploy"),
      {
        kind: "run",
        networks: ["mainnet", "preprod"],
        sha: null,
      },
    );
    assert.deepEqual(
      parseNetworkCommand("/deploy preprod mainnet", "/deploy"),
      {
        kind: "run",
        networks: ["mainnet", "preprod"],
        sha: null,
      },
    );
    assert.deepEqual(parseNetworkCommand("/Deploy MAINNET", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(
      parseNetworkCommand("/deploy mainnet mainnet", "/deploy"),
      {
        kind: "run",
        networks: ["mainnet"],
        sha: null,
      },
    );
    // `all` is still accepted and means nothing more than mainnet.
    assert.deepEqual(parseNetworkCommand("/deploy all", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("/deploy ALL", "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
  });

  it("reads one full head SHA and refuses short or competing SHAs", () => {
    assert.deepEqual(
      parseNetworkCommand(`/deploy preprod ${FORK_SHA}`, "/deploy"),
      {
        kind: "run",
        networks: ["preprod"],
        sha: FORK_SHA,
      },
    );
    assert.deepEqual(
      parseNetworkCommand(`/deploy ${FORK_SHA.toUpperCase()} all`, "/deploy"),
      { kind: "run", networks: ["mainnet"], sha: FORK_SHA },
    );
    // A short prefix is brute-forceable, so it is not an approval.
    assert.deepEqual(
      parseNetworkCommand("/deploy preprod a1b2c3d", "/deploy"),
      {
        kind: "usage",
      },
    );
    assert.deepEqual(parseNetworkCommand(`/deploy ${FORK_SHA}`, "/deploy"), {
      kind: "run",
      networks: ["mainnet"],
      sha: FORK_SHA,
    });
    assert.deepEqual(
      parseNetworkCommand(
        `/deploy preprod ${FORK_SHA} ${STALE_SHA}`,
        "/deploy",
      ),
      { kind: "usage" },
    );
  });
});

describe("parseNetworkCommand --force", () => {
  it("reads --force only for a command that allows it", () => {
    assert.deepEqual(
      parseNetworkCommand("/deploy mainnet --force", "/deploy", {
        allowForce: true,
      }),
      { kind: "run", networks: ["mainnet"], sha: null, force: true },
    );
    assert.deepEqual(
      parseNetworkCommand("/deploy --FORCE all", "/deploy", {
        allowForce: true,
      }),
      { kind: "run", networks: ["mainnet"], sha: null, force: true },
    );
    // /reset-db does not take the flag.
    assert.deepEqual(
      parseNetworkCommand("/reset-db mainnet --force", "/reset-db"),
      { kind: "usage" },
    );
  });

  it("needs no network word", () => {
    assert.deepEqual(
      parseNetworkCommand("/deploy --force", "/deploy", { allowForce: true }),
      { kind: "run", networks: ["mainnet"], sha: null, force: true },
    );
  });
});

describe("isWritePermission", () => {
  it("allows admin, maintain, and write", () => {
    assert.equal(isWritePermission("admin"), true);
    assert.equal(isWritePermission("maintain"), true);
    assert.equal(isWritePermission("write"), true);
  });

  it("rejects read, triage, and missing", () => {
    assert.equal(isWritePermission("read"), false);
    assert.equal(isWritePermission("triage"), false);
    assert.equal(isWritePermission("none"), false);
    assert.equal(isWritePermission(undefined), false);
  });
});

describe("usageMessage", () => {
  it("lists the Mainnet commands, says Preprod is frozen, and does not deploy on its own", () => {
    const message = usageMessage();
    assert.match(message, /^Usage: `\/deploy`/);
    for (const example of Object.values(DEPLOY_EXAMPLES)) {
      assert.ok(message.includes(`\`${example}\``), example);
    }
    assert.match(message, /`mainnet` and `all` are still accepted/);
    assert.doesNotMatch(message, /\/deploy (mainnet|all)/);
    assert.match(message, /old Preprod is frozen/);
    assert.doesNotMatch(message, /\/deploy preprod/);
    assert.doesNotMatch(message, /\/deploy mainnet preprod/);
    assert.match(message, /CMO/);
    assert.doesNotMatch(message, /@vercel/);
  });
});

describe("deployTargets", () => {
  it("always deploys web and core together per network, and CMO and its website on mainnet", () => {
    const mainnet = deployTargets(["mainnet"]);
    assert.deepEqual(
      mainnet.map((target) => `${target.network}:${target.app}`),
      ["mainnet:web", "mainnet:core", "mainnet:cmo", "mainnet:cmo-website"],
    );
    assert.equal(mainnet[0].projectId, VERCEL_PROJECTS.mainnet.web.id);
    assert.equal(mainnet[1].projectId, VERCEL_PROJECTS.mainnet.core.id);
    assert.equal(mainnet[2].projectId, VERCEL_PROJECTS.mainnet.cmo.id);
    assert.equal(
      mainnet[3].projectId,
      VERCEL_PROJECTS.mainnet["cmo-website"].id,
    );

    // The frozen Preprod has no project: naming it deploys nothing.
    assert.deepEqual(deployTargets(["preprod"]), []);
    assert.deepEqual(
      deployTargets(["mainnet", "preprod"]).map((target) => target.network),
      mainnet.map((target) => target.network),
    );
  });

  it("limits targets to the named apps", () => {
    assert.deepEqual(
      deployTargets(["mainnet", "preprod"], ["core"]).map(
        (target) => `${target.network}:${target.app}`,
      ),
      ["mainnet:core"],
    );
  });
});

describe("project ids", () => {
  it("matches relatedProjects in vercel.json", async () => {
    const web = JSON.parse(
      await readFile(path.join(repoRoot, "apps/web/vercel.json"), "utf8"),
    );
    const core = JSON.parse(
      await readFile(path.join(repoRoot, "apps/core/vercel.json"), "utf8"),
    );

    assert.ok(web.relatedProjects.includes(VERCEL_PROJECTS.mainnet.core.id));
    assert.ok(core.relatedProjects.includes(VERCEL_PROJECTS.mainnet.web.id));
    assert.match(VERCEL_TEAM_ID, /^team_/);
  });

  it("holds real Vercel project ids", () => {
    // `/deploy` and PR cleanup run this map from main; one unknown id fails
    // them for every pull request.
    for (const network of Object.values(VERCEL_PROJECTS)) {
      for (const project of Object.values(network)) {
        assert.match(project.id, /^prj_[A-Za-z0-9]{28}$/, project.name);
      }
    }
  });

  it("deploys CMO like web", async () => {
    const web = JSON.parse(
      await readFile(path.join(repoRoot, "apps/web/vercel.json"), "utf8"),
    );
    const cmo = JSON.parse(
      await readFile(path.join(repoRoot, "apps/cmo/vercel.json"), "utf8"),
    );

    assert.equal(
      cmo.installCommand,
      "pnpm install --frozen-lockfile --filter cmo...",
    );
    // The CMO.XYZ website too: Git deploys main only, previews come from /deploy.
    for (const app of ["cmo", "cmo-website"]) {
      const config = JSON.parse(
        await readFile(path.join(repoRoot, "apps", app, "vercel.json"), "utf8"),
      );
      assert.deepEqual(config.git, web.git, app);
    }
  });
});

describe("createGitDeployment", () => {
  it("creates a preview git deployment with forceNew", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        json: async () => ({
          id: "dpl_1",
          url: "sokosumi-app-mainnet-abc.vercel.app",
          inspectorUrl: "https://vercel.com/inspect/dpl_1",
          readyState: "QUEUED",
        }),
      };
    };

    const target = deployTargets(["mainnet"])[0];
    const deployment = await createGitDeployment({
      token: "tok",
      teamId: VERCEL_TEAM_ID,
      target,
      repoId: 123,
      ref: "feat/preview",
      sha: "abc123",
      fetchImpl,
    });

    assert.equal(deployment.id, "dpl_1");
    assert.equal(calls.length, 1);
    const posted = new URL(calls[0].url);
    assert.equal(posted.origin, "https://api.vercel.com");
    assert.equal(posted.pathname, "/v13/deployments");
    assert.equal(posted.searchParams.get("forceNew"), "1");
    assert.equal(posted.searchParams.get("teamId"), VERCEL_TEAM_ID);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.project, target.projectId);
    assert.equal(body.name, target.name);
    assert.equal(body.gitSource.type, "github");
    assert.equal(body.gitSource.repoId, 123);
    assert.equal(body.gitSource.ref, "feat/preview");
    assert.equal(body.gitSource.sha, "abc123");
    assert.equal(body.target, undefined);
  });

  it("puts Vercel's error code and message in the thrown error", async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: { code: "bad_request", message: "Invalid preview suffix" },
      }),
    });
    const target = deployTargets(["mainnet"], ["cmo"])[0];

    await assert.rejects(
      createGitDeployment({
        token: "tok",
        teamId: VERCEL_TEAM_ID,
        target,
        repoId: 123,
        ref: "feat/preview",
        sha: "abc123",
        fetchImpl,
      }),
      {
        message:
          "Vercel deploy failed for cmo-app (400): bad_request: Invalid preview suffix",
      },
    );
  });

  it("keeps the status when the error body is not JSON", async () => {
    const fetchImpl = async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    });

    await assert.rejects(
      createGitDeployment({
        token: "tok",
        teamId: VERCEL_TEAM_ID,
        target: deployTargets(["mainnet"], ["web"])[0],
        repoId: 123,
        ref: "feat/preview",
        sha: "abc123",
        fetchImpl,
      }),
      { message: "Vercel deploy failed for sokosumi-app-mainnet (502)" },
    );
  });
});

describe("runPreviewDeployComment", () => {
  it("no-ops when the comment is not on a pull request", async () => {
    const posted = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet",
      isPullRequest: false,
      postComment: async (body) => {
        posted.push(body);
      },
    });
    assert.equal(result.kind, "ignore");
    assert.deepEqual(posted, []);
  });

  it("replies with usage for an unknown word", async () => {
    const posted = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy invalid",
      isPullRequest: true,
      commentAuthor: "alice",
      readPermission: async () => "write",
      postComment: async (body) => {
        posted.push(body);
      },
    });
    assert.equal(result.kind, "usage");
    assert.equal(posted.length, 1);
    assert.deepEqual(posted, [usageMessage()]);
  });

  it("refuses commenters without write access", async () => {
    const posted = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      commentAuthor: "outsider",
      readPermission: async () => "read",
      postComment: async (body) => {
        posted.push(body);
      },
    });
    assert.equal(result.kind, "denied");
    assert.match(posted[0], /write access/i);
  });

  function commentDeploy(
    commentBody,
    {
      headRepo = { id: 2, fork: true },
      headRef = "main",
      files = [{ filename: "apps/web/app/page.tsx" }],
    } = {},
  ) {
    const posted = [];
    const reactions = [];
    const created = [];
    const prepared = [];
    const steps = [];
    const upserts = [];
    const result = runPreviewDeployComment({
      commentBody,
      isPullRequest: true,
      commentAuthor: "alice",
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        // A fork branch may share a name with one of ours.
        head: { sha: FORK_SHA, ref: headRef, repo: headRepo },
        base: { repo: { id: 1 } },
      }),
      listFiles: async () => files,
      pointBranch: async ({ branch, sha }) => {
        steps.push({ branch, sha });
      },
      prepareResources: async (options) => {
        steps.push("prepare");
        prepared.push(options);
      },
      createDeployment: async (input) => {
        created.push(input);
        return { id: `dpl_${input.target.app}`, readyState: "READY" };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async (body) => {
        posted.push(body);
      },
      addReaction: async (content) => {
        reactions.push(content);
      },
      upsertPreviewComment: async (input) => {
        upserts.push(input);
      },
    });
    return { result, posted, reactions, created, prepared, steps, upserts };
  }

  it("asks a fork pull request for the head SHA before touching anything", async () => {
    const run = commentDeploy("/deploy mainnet");
    assert.equal((await run.result).kind, "sha-required");
    assert.equal(run.posted.length, 1);
    assert.match(run.posted[0], /fork/i);
    assert.ok(run.posted[0].includes("`/deploy <sha>`"));
    // Pasting the current head would approve commits nobody reviewed.
    assert.ok(!run.posted[0].includes(FORK_SHA));
    assert.deepEqual(run.reactions, []);
    assert.deepEqual(run.prepared, []);
    assert.deepEqual(run.created, []);
  });

  it("refuses a fork deploy whose SHA is not the current head", async () => {
    const run = commentDeploy(`/deploy mainnet ${STALE_SHA}`);
    assert.equal((await run.result).kind, "sha-mismatch");
    assert.ok(run.posted[0].includes(STALE_SHA));
    // Pasting the current head would approve commits nobody reviewed.
    assert.ok(!run.posted[0].includes(FORK_SHA));
    assert.deepEqual(run.reactions, []);
    assert.deepEqual(run.prepared, []);
    assert.deepEqual(run.created, []);
  });

  it("deploys exactly the approved fork commit from our fork preview branch", async () => {
    const run = commentDeploy(`/deploy mainnet ${FORK_SHA}`);
    assert.equal((await run.result).kind, "deploy");
    assert.deepEqual(run.posted, []);
    assert.deepEqual(run.reactions, ["eyes", "rocket"]);
    // Vercel refuses env vars for a branch that does not exist yet.
    assert.deepEqual(run.steps, [
      { branch: "preview-fork/pr-12", sha: FORK_SHA },
      "prepare",
    ]);
    assert.equal(run.created.length, 3);
    for (const input of run.created) {
      assert.equal(input.repoId, 1);
      assert.equal(input.sha, FORK_SHA);
      assert.equal(input.ref, "preview-fork/pr-12");
    }
    // Core env vars are scoped to that branch, never the fork's `main`.
    assert.equal(run.prepared[0].ref, "preview-fork/pr-12");
    // Vercel never comments on the fork PR, so the workflow lists the URLs.
    assert.equal(run.upserts.length, 1);
    assert.equal(run.upserts[0].issueNumber, 12);
    assert.equal(run.upserts[0].sha, FORK_SHA);
    assert.deepEqual(
      run.upserts[0].deployments.map(({ id }) => id),
      ["dpl_web", "dpl_core", "dpl_cmo"],
    );
  });

  it("refuses a fork that changes Vercel config, or whose file list is capped", async () => {
    for (const files of [
      [{ filename: "apps/core/vercel.json" }],
      Array.from({ length: GITHUB_PR_FILES_LIMIT }, (_, index) => ({
        filename: `apps/web/file-${index}.ts`,
      })),
    ]) {
      const run = commentDeploy(`/deploy mainnet ${FORK_SHA}`, { files });
      assert.equal((await run.result).kind, "fork-vercel-config");
      assert.match(run.posted[0], /vercel\.json/);
      assert.deepEqual(run.steps, []);
      assert.deepEqual(run.created, []);
    }
  });

  it("refuses a same-repo pull request from a reserved preview-fork branch", async () => {
    const run = commentDeploy("/deploy mainnet", {
      headRepo: { id: 1 },
      headRef: "preview-fork/pr-3",
    });
    assert.equal((await run.result).kind, "reserved-branch");
    assert.deepEqual(run.steps, []);
    assert.deepEqual(run.created, []);
  });

  it("never writes a branch for a same-repo pull request", async () => {
    const run = commentDeploy("/deploy mainnet", { headRepo: { id: 1 } });
    assert.equal((await run.result).kind, "deploy");
    assert.deepEqual(run.steps, ["prepare"]);
    assert.equal(run.created[0].ref, "main");
    // Vercel comments on a same-repo PR itself.
    assert.deepEqual(run.upserts, []);
  });

  it("treats a pull request whose head repo was deleted as a fork", async () => {
    const run = commentDeploy("/deploy mainnet", { headRepo: null });
    assert.equal((await run.result).kind, "sha-required");
    assert.deepEqual(run.created, []);
  });

  it("refuses a same-repo deploy that names a stale SHA", async () => {
    const run = commentDeploy(`/deploy mainnet ${STALE_SHA}`, {
      headRepo: { id: 1 },
    });
    assert.equal((await run.result).kind, "sha-mismatch");
    assert.equal(run.posted.length, 1);
    assert.deepEqual(run.created, []);
  });

  it("creates web, core, and CMO previews for mainnet", async () => {
    const posted = [];
    const reactions = [];
    const created = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      commentAuthor: "alice",
      repoId: 99,
      readPermission: async () => "admin",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: "deadbeef", ref: "feat/x", repo: { id: 99, fork: false } },
        base: { repo: { id: 99 } },
      }),
      listFiles: async () => [{ filename: "apps/web/app/page.tsx" }],
      prepareResources: async () => {},
      createDeployment: async (input) => {
        created.push(input);
        return {
          id: `dpl_${input.target.app}`,
          url: `${input.target.name}.vercel.app`,
          inspectorUrl: `https://vercel.com/${input.target.name}`,
          alias: [`${input.target.name}-git-feat-x.preview.sokosumi.com`],
          readyState: "READY",
        };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async (body) => {
        posted.push(body);
      },
      addReaction: async (content) => {
        reactions.push(content);
      },
    });
    assert.equal(result.kind, "deploy");
    assert.equal(created.length, 3);
    assert.deepEqual(
      created.map((item) => item.target.app),
      ["web", "core", "cmo"],
    );
    assert.equal(created[0].sha, "deadbeef");
    assert.equal(created[0].ref, "feat/x");
    assert.equal(created[0].repoId, 99);
    assert.deepEqual(posted, []);
    assert.deepEqual(reactions, ["eyes", "rocket"]);
  });

  it("adds the CMO.XYZ website preview when the PR changes it", async () => {
    const prepared = [];
    const created = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      commentAuthor: "alice",
      repoId: 99,
      readPermission: async () => "admin",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: "deadbeef", ref: "feat/x", repo: { id: 99, fork: false } },
        base: { repo: { id: 99 } },
      }),
      listFiles: async () => [
        { filename: "apps/cmo-website/public/index.html" },
      ],
      prepareResources: async (_options, targets) => {
        prepared.push(...targets.map((target) => target.app));
      },
      createDeployment: async (input) => {
        created.push(input.target.app);
        return { id: `dpl_${input.target.app}`, readyState: "READY" };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async () => {},
      addReaction: async () => {},
    });
    assert.equal(result.kind, "deploy");
    assert.deepEqual(created, ["web", "core", "cmo", "cmo-website"]);
    assert.deepEqual(prepared, created);
  });

  it("reacts eyes then rocket on the triggering comment via the GitHub API", async () => {
    const calls = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      commentAuthor: "alice",
      commentId: 4242,
      repoOwner: "acme",
      repoName: "sokosumi",
      githubToken: "tok",
      repoId: 99,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: "deadbeef", ref: "feat/x", repo: { id: 99, fork: false } },
        base: { repo: { id: 99 } },
      }),
      listFiles: async () => [{ filename: "packages/utils/src/index.ts" }],
      prepareResources: async () => {},
      createDeployment: async (input) => ({
        id: `dpl_${input.target.app}`,
        readyState: "READY",
      }),
      pollDeployment: async (deployment) => deployment,
      fetchImpl: async (url, init) => {
        calls.push({
          url: String(url),
          method: init?.method,
          body: init?.body,
        });
        return {
          ok: true,
          json: async () => ({ id: 1, content: "rocket" }),
        };
      },
    });
    assert.equal(result.kind, "deploy");
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.method === "POST"));
    assert.ok(
      calls.every(
        (call) =>
          call.url ===
          "https://api.github.com/repos/acme/sokosumi/issues/comments/4242/reactions",
      ),
    );
    assert.deepEqual(JSON.parse(calls[0].body), { content: "eyes" });
    assert.deepEqual(JSON.parse(calls[1].body), { content: "rocket" });
  });

  it("comments when creating a deployment fails", async () => {
    const posted = [];
    const reactions = [];
    await assert.rejects(
      () =>
        runPreviewDeployComment({
          commentBody: "/deploy mainnet",
          isPullRequest: true,
          commentAuthor: "alice",
          repoId: 99,
          readPermission: async () => "write",
          readPullRequest: async () => ({
            state: "open",
            number: 12,
            head: { sha: "abc", ref: "feat", repo: { id: 99 } },
            base: { repo: { id: 99 } },
          }),
          listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
          prepareResources: async () => {},
          createDeployment: async () => {
            throw new Error("nope");
          },
          postComment: async (body) => {
            posted.push(body);
          },
          addReaction: async (content) => {
            reactions.push(content);
          },
        }),
      /nope/,
    );
    assert.match(posted[0], /Preview deploy failed: nope/);
    assert.deepEqual(reactions, ["eyes"]);
  });

  it("comments when a preview deployment is not READY", async () => {
    const posted = [];
    const reactions = [];
    await assert.rejects(
      () =>
        runPreviewDeployComment({
          commentBody: "/deploy mainnet",
          isPullRequest: true,
          commentAuthor: "alice",
          repoId: 99,
          readPermission: async () => "write",
          readPullRequest: async () => ({
            state: "open",
            number: 12,
            head: { sha: "abc", ref: "feat", repo: { id: 99 } },
            base: { repo: { id: 99 } },
          }),
          listFiles: async () => ["apps/web/app/page.tsx"],
          prepareResources: async () => {},
          createDeployment: async (input) => ({
            id: `dpl_${input.target.app}`,
            readyState: input.target.app === "core" ? "ERROR" : "READY",
          }),
          pollDeployment: async (deployment) => deployment,
          postComment: async (body) => {
            posted.push(body);
          },
          addReaction: async (content) => {
            reactions.push(content);
          },
        }),
      /sokosumi-core-mainnet \(ERROR\)/,
    );
    assert.match(
      posted[0],
      /Preview deploy failed: sokosumi-core-mainnet \(ERROR\)/,
    );
    assert.deepEqual(reactions, ["eyes"]);
  });
});

describe("fork preview comment", () => {
  const web = {
    id: "dpl_web",
    name: "sokosumi-app-mainnet",
    url: "sokosumi-app-mainnet-ewf2cvdf2.preview.sokosumi.com",
    alias: ["sokosumi-app-mainnet-git-preview-fork-pr-12.preview.sokosumi.com"],
    readyState: "READY",
  };
  const preprod = {
    id: "dpl_preprod",
    name: "sokosumi-app-preprod",
    url: "sokosumi-app-preprod-abc.preview.sokosumi.com",
    alias: ["sokosumi-app-preprod-git-preview-fork-pr-12.preview.sokosumi.com"],
    readyState: "READY",
  };

  it("prefers Vercel's branch alias over the deployment URL", () => {
    assert.equal(
      previewUrl({
        url: "x-abc.vercel.app",
        alias: ["custom.example.com", "x-git-preview-fork-pr-12.vercel.app"],
      }),
      "https://x-git-preview-fork-pr-12.vercel.app",
    );
    assert.equal(
      previewUrl({ url: "x-abc.vercel.app" }),
      "https://x-abc.vercel.app",
    );
  });

  it("lists each project's alias, state, and approved commit", () => {
    const body = forkPreviewCommentBody([web], FORK_SHA);
    assert.ok(body.startsWith(FORK_PREVIEW_COMMENT_MARKER));
    assert.ok(
      body.includes(
        `| \`sokosumi-app-mainnet\` | https://sokosumi-app-mainnet-git-preview-fork-pr-12.preview.sokosumi.com | READY | ${FORK_SHA} |`,
      ),
    );
  });

  it("replaces a redeployed project's row and keeps the others", () => {
    const first = forkPreviewCommentBody([web, preprod], STALE_SHA);
    const body = forkPreviewCommentBody([web], FORK_SHA, first);
    const rows = body.split("\n").filter((line) => line.startsWith("| `"));
    assert.deepEqual(rows, [
      `| \`sokosumi-app-mainnet\` | https://${web.alias[0]} | READY | ${FORK_SHA} |`,
      `| \`sokosumi-app-preprod\` | https://${preprod.alias[0]} | READY | ${STALE_SHA} |`,
    ]);
  });

  function github(pages) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({
        url: String(url),
        method: init.method ?? "GET",
        body: init.body ? JSON.parse(init.body).body : undefined,
      });
      const body = init.method ? { id: 1 } : (pages.shift() ?? []);
      return new Response(JSON.stringify(body), { status: 200 });
    };
    return { calls, fetchImpl };
  }

  const upsert = (fetchImpl, deployments = [web]) =>
    upsertForkPreviewComment({
      fetchImpl,
      githubToken: "gh",
      repoOwner: "masumi-network",
      repoName: "sokosumi",
      issueNumber: 12,
      deployments,
      sha: FORK_SHA,
    });

  it("posts a new comment when the bot has none", async () => {
    // A commenter can paste the marker; only the bot's comment counts.
    const { calls, fetchImpl } = github([
      [
        {
          id: 5,
          user: { login: "mallory" },
          body: FORK_PREVIEW_COMMENT_MARKER,
        },
      ],
    ]);
    await upsert(fetchImpl);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, "POST");
    assert.equal(
      calls[1].url,
      "https://api.github.com/repos/masumi-network/sokosumi/issues/12/comments",
    );
    assert.equal(calls[1].body, forkPreviewCommentBody([web], FORK_SHA));
  });

  it("edits the bot's earlier comment in place, on a later page too", async () => {
    const earlier = forkPreviewCommentBody([preprod], STALE_SHA);
    const { calls, fetchImpl } = github([
      Array.from({ length: 100 }, (_, index) => ({
        id: index,
        user: { login: "alice" },
        body: "LGTM",
      })),
      [{ id: 777, user: { login: "github-actions[bot]" }, body: earlier }],
    ]);
    await upsert(fetchImpl);
    assert.deepEqual(
      calls.map(({ method }) => method),
      ["GET", "GET", "PATCH"],
    );
    assert.ok(calls[1].url.includes("page=2"));
    assert.equal(
      calls[2].url,
      "https://api.github.com/repos/masumi-network/sokosumi/issues/comments/777",
    );
    assert.equal(
      calls[2].body,
      forkPreviewCommentBody([web], FORK_SHA, earlier),
    );
  });

  it("keeps a fork deploy successful when the comment fails", async () => {
    const run = runPreviewDeployComment({
      commentBody: `/deploy mainnet ${FORK_SHA}`,
      isPullRequest: true,
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: FORK_SHA, ref: "main", repo: { id: 2 } },
        base: { repo: { id: 1 } },
      }),
      listFiles: async () => [{ filename: "apps/web/app/page.tsx" }],
      pointBranch: async () => {},
      prepareResources: async () => {},
      createDeployment: async ({ target }) => ({
        id: `dpl_${target.app}`,
        readyState: "READY",
      }),
      pollDeployment: async (deployment) => deployment,
      postComment: async () => assert.fail("no failure reply"),
      addReaction: async () => {},
      upsertPreviewComment: async () => {
        throw new Error("GitHub 403");
      },
    });
    assert.equal((await run).kind, "deploy");
  });
});

describe("fork preview branch", () => {
  function github(responses) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({
        url: String(url),
        method: init.method,
        body: init.body ? JSON.parse(init.body) : undefined,
      });
      const [status, body] = responses.shift();
      return new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      });
    };
    const options = {
      fetchImpl,
      githubToken: "token",
      repoOwner: "owner",
      repoName: "repo",
      branch: "preview-fork/pr-12",
    };
    return { calls, options };
  }
  const refs = "https://api.github.com/repos/owner/repo/git/refs";

  it("creates the branch at the approved commit", async () => {
    const { calls, options } = github([[201, {}]]);
    await pointForkPreviewBranch({ ...options, sha: FORK_SHA });
    assert.deepEqual(calls, [
      {
        url: refs,
        method: "POST",
        body: { ref: "refs/heads/preview-fork/pr-12", sha: FORK_SHA },
      },
    ]);
  });

  it("force-moves an existing branch to the approved commit", async () => {
    const { calls, options } = github([
      [422, { message: "Reference already exists" }],
      [200, { object: { sha: FORK_SHA } }],
    ]);
    await pointForkPreviewBranch({ ...options, sha: FORK_SHA });
    assert.deepEqual(calls[1], {
      url: `${refs}/heads/preview-fork/pr-12`,
      method: "PATCH",
      body: { sha: FORK_SHA, force: true },
    });
  });

  it("throws when GitHub moves the branch to another commit", async () => {
    const { options } = github([
      [422, { message: "Reference already exists" }],
      [200, { object: { sha: STALE_SHA } }],
    ]);
    await assert.rejects(
      pointForkPreviewBranch({ ...options, sha: FORK_SHA }),
      /did not move preview-fork\/pr-12/,
    );
  });

  it("throws when GitHub refuses the branch", async () => {
    const { options } = github([[403, { message: "Resource not accessible" }]]);
    await assert.rejects(
      pointForkPreviewBranch({ ...options, sha: FORK_SHA }),
      /GitHub 403: .*Resource not accessible/,
    );
  });

  it("deletes the branch and treats a missing one as deleted", async () => {
    for (const status of [204, 404, 422]) {
      const { calls, options } = github([[status]]);
      await deleteForkPreviewBranch(options);
      assert.equal(calls[0].method, "DELETE");
      assert.equal(calls[0].url, `${refs}/heads/preview-fork/pr-12`);
    }
    const { options } = github([[403, { message: "nope" }]]);
    await assert.rejects(deleteForkPreviewBranch(options), /GitHub 403/);
  });
});

describe("pollDeploymentUntilSettled", () => {
  it("polls until the deployment is READY", async () => {
    const calls = [];
    const result = await pollDeploymentUntilSettled({
      deployment: { id: "dpl_1", readyState: "QUEUED" },
      token: "tok",
      teamId: VERCEL_TEAM_ID,
      timeoutMs: 60_000,
      intervalMs: 1,
      sleep: async () => {},
      fetchImpl: async () => {
        calls.push(true);
        return {
          ok: true,
          json: async () => ({
            id: "dpl_1",
            url: "x.vercel.app",
            readyState: "READY",
          }),
        };
      },
    });
    assert.equal(result.readyState, "READY");
    assert.equal(calls.length, 1);
  });

  it("keeps the last known deployment when a poll response is not ok", async () => {
    const urls = [];
    const result = await pollDeploymentUntilSettled({
      deployment: { id: "dpl_1", readyState: "QUEUED" },
      token: "tok",
      teamId: VERCEL_TEAM_ID,
      timeoutMs: 60_000,
      intervalMs: 1,
      sleep: async () => {},
      fetchImpl: async (url) => {
        urls.push(String(url));
        if (urls.length === 1) {
          return { ok: false, json: async () => ({ error: "rate limit" }) };
        }
        return {
          ok: true,
          json: async () => ({ id: "dpl_1", readyState: "READY" }),
        };
      },
    });
    assert.equal(result.readyState, "READY");
    assert.equal(urls.length, 2);
    assert.match(urls[1], /\/dpl_1/);
  });

  it("treats BLOCKED as terminal", async () => {
    const result = await pollDeploymentUntilSettled({
      deployment: { id: "dpl_1", readyState: "BLOCKED" },
      token: "tok",
      teamId: VERCEL_TEAM_ID,
      fetchImpl: async () => {
        throw new Error("should not poll");
      },
    });
    assert.equal(result.readyState, "BLOCKED");
  });

  it("throws when polling times out", async () => {
    await assert.rejects(
      () =>
        pollDeploymentUntilSettled({
          deployment: { id: "dpl_1", readyState: "QUEUED" },
          token: "tok",
          teamId: VERCEL_TEAM_ID,
          timeoutMs: 0,
          intervalMs: 1,
          sleep: async () => {},
          fetchImpl: async () => {
            throw new Error("should not poll");
          },
        }),
      /did not finish/,
    );
  });
});

describe("settlePreviewDeployments", () => {
  // A job that ends early releases the per-PR queue while a Core build it
  // started can still migrate, and a queued reset could then restore the
  // branch under it.
  function deferred() {
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  async function settledBefore(promise, release) {
    let done = false;
    const watched = promise.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );
    await new Promise((resolve) => setImmediate(resolve));
    const early = done;
    release();
    await watched;
    return early;
  }

  it("waits for every poll before it reports a failed one", async () => {
    const core = deferred();
    const run = settlePreviewDeployments({
      networks: ["mainnet"],
      git: {},
      prepareResources: async () => {},
      createDeployment: async ({ target }) => ({
        id: target.app,
        readyState: "BUILDING",
      }),
      pollDeployment: async (deployment) => {
        if (deployment.id === "web") {
          throw new Error("fetch failed");
        }
        await core.promise;
        return { ...deployment, readyState: "READY" };
      },
    });
    assert.equal(await settledBefore(run, core.resolve), false);
    await assert.rejects(run, /fetch failed/);
  });

  it("polls the created deployments, then reports the first failure", async () => {
    const core = deferred();
    const polled = [];
    const run = settlePreviewDeployments({
      networks: ["mainnet"],
      git: {},
      prepareResources: async () => {},
      createDeployment: async ({ target }) => {
        if (target.app === "web") {
          throw new Error("Vercel 500");
        }
        return { id: target.app, readyState: "BUILDING" };
      },
      pollDeployment: async (deployment) => {
        polled.push(deployment.id);
        await core.promise;
        throw new Error("poll failed");
      },
    });
    assert.equal(await settledBefore(run, core.resolve), false);
    // web comes first in the target order, so its create error wins.
    await assert.rejects(run, /Vercel 500/);
    assert.deepEqual(polled, ["core", "cmo", "cmo-website"]);
  });
});

describe("runPreviewFromGithubEvent", () => {
  it("never deploys from PR open, update, reopen, or close events", async () => {
    for (const eventName of ["pull_request", "pull_request_target"]) {
      for (const action of ["opened", "synchronize", "reopened", "closed"]) {
        assert.deepEqual(
          await runPreviewFromGithubEvent({ eventName, event: { action } }),
          { kind: "ignore" },
        );
      }
    }
  });

  it("routes issue_comment events to the comment deploy", async () => {
    const created = [];
    const result = await runPreviewFromGithubEvent({
      eventName: "issue_comment",
      event: {
        action: "created",
        comment: { body: "/deploy mainnet", user: { login: "alice" }, id: 1 },
        issue: { pull_request: {}, number: 12 },
        repository: { id: 99 },
      },
      isPullRequest: true,
      commentAuthor: "alice",
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: "deadbeef", ref: "feat/x", repo: { id: 99 } },
        base: { repo: { id: 99 } },
      }),
      listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
      prepareResources: async () => {},
      createDeployment: async (input) => {
        created.push(input);
        return { id: `dpl_${input.target.app}`, readyState: "READY" };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async () => {},
      addReaction: async () => {},
    });
    assert.equal(result.kind, "deploy");
    assert.equal(created.length, 3);
  });
});

describe("summarizeCliDeployResult", () => {
  it("keeps only id, name, and readyState from deployment payloads", () => {
    assert.deepEqual(
      summarizeCliDeployResult({
        kind: "deploy",
        deployments: [
          {
            id: "dpl_1",
            name: "sokosumi-app-mainnet",
            readyState: "READY",
            env: [{ key: "DATABASE_URL" }],
            project: { settings: { crons: [] } },
          },
        ],
      }),
      {
        kind: "deploy",
        deployments: [
          {
            id: "dpl_1",
            name: "sokosumi-app-mainnet",
            readyState: "READY",
          },
        ],
      },
    );
  });

  it("leaves results without deployments unchanged", () => {
    assert.deepEqual(summarizeCliDeployResult({ kind: "ignore" }), {
      kind: "ignore",
    });
  });
});

describe("changesVercelConfig", () => {
  it("matches Vercel project config files only", () => {
    for (const filename of [
      "apps/core/vercel.json",
      "vercel.json",
      "apps/web/vercel.ts",
      "now.json",
    ]) {
      assert.ok(changesVercelConfig([{ filename }]), filename);
    }
    assert.ok(
      !changesVercelConfig([
        { filename: "docs/vercel.md" },
        { filename: "apps/web/vercel.json.bak" },
        { filename: "scripts/ci/vercel-deploy.mjs" },
      ]),
    );
    assert.ok(
      changesVercelConfig([
        {
          filename: "apps/core/config.json",
          previous_filename: "apps/core/vercel.json",
        },
      ]),
    );
  });
});

describe("previewApps", () => {
  it("builds the CMO.XYZ website only when the PR changes it", () => {
    assert.deepEqual(previewApps([{ filename: "apps/web/app/page.tsx" }]), [
      "web",
      "core",
      "cmo",
    ]);
    assert.deepEqual(
      previewApps([{ filename: "apps/cmo-website/public/index.html" }]),
      ["web", "core", "cmo", "cmo-website"],
    );
    assert.deepEqual(previewApps(["apps/cmo-website/vercel.json"]), [
      "web",
      "core",
      "cmo",
      "cmo-website",
    ]);
  });

  it("reads ./ paths and skips a PR that only deletes site files", () => {
    assert.ok(
      previewApps(["./apps/cmo-website/public/index.html"]).includes(
        "cmo-website",
      ),
    );
    assert.equal(
      previewApps([
        { filename: "apps/cmo-website/public/index.html", status: "removed" },
      ]).includes("cmo-website"),
      false,
    );
  });
});

describe("preview change gating", () => {
  it("matches web, core, CMO, and workspace package paths", () => {
    assert.equal(isPreviewRelevantPath("apps/web/app/page.tsx"), true);
    assert.equal(isPreviewRelevantPath("apps/core/src/index.ts"), true);
    assert.equal(isPreviewRelevantPath("apps/cmo/src/app/page.tsx"), true);
    assert.equal(
      isPreviewRelevantPath("apps/cmo-website/public/index.html"),
      true,
    );
    assert.equal(
      isPreviewRelevantPath("packages/database/prisma/schema.prisma"),
      true,
    );
    assert.equal(isPreviewRelevantPath("./packages/utils/src/index.ts"), true);
  });

  it("ignores docs, scripts, workflows, and repo roots", () => {
    assert.equal(isPreviewRelevantPath("docs/guide.md"), false);
    assert.equal(isPreviewRelevantPath("README.md"), false);
    assert.equal(isPreviewRelevantPath("scripts/ci/vercel-deploy.mjs"), false);
    assert.equal(
      isPreviewRelevantPath(".github/workflows/preview-deploy.yml"),
      false,
    );
    assert.equal(isPreviewRelevantPath("apps/apple/x.swift"), false);
    assert.equal(isPreviewRelevantPath("apps/web"), false);
    assert.equal(isPreviewRelevantPath(""), false);
    assert.equal(isPreviewRelevantPath(undefined), false);
    assert.equal(isPreviewRelevantPath(null), false);
  });

  it("detects relevant changes in PR file lists", () => {
    assert.equal(hasPreviewRelevantChanges([]), false);
    assert.equal(hasPreviewRelevantChanges(undefined), false);
    assert.equal(
      hasPreviewRelevantChanges([
        { filename: "docs/guide.md" },
        { filename: "README.md" },
      ]),
      false,
    );
    assert.equal(
      hasPreviewRelevantChanges([
        { filename: "docs/guide.md" },
        { filename: "packages/net/src/index.ts" },
      ]),
      true,
    );
    assert.equal(hasPreviewRelevantChanges(["apps/core/vercel.json"]), true);
  });

  it("explains the skip and how to get a preview", () => {
    const message = noPreviewChangesMessage();
    assert.match(message, /No preview deployment/);
    assert.match(message, /apps\/web/);
    assert.match(message, /apps\/core/);
    assert.match(message, /apps\/cmo\//);
    assert.match(message, /apps\/cmo-website/);
    assert.match(message, /packages\//);
    assert.match(message, /\/deploy --force/);
  });

  it("covers the transitive workspace dependencies of web and core", async () => {
    const packageDir = (name) => {
      if (name === "web") {
        return "apps/web";
      }
      if (name === "@sokosumi/core") {
        return "apps/core";
      }
      assert.match(name, /^@sokosumi\//);
      return `packages/${name.slice("@sokosumi/".length)}`;
    };
    const readPackage = async (dir) =>
      JSON.parse(
        await readFile(path.join(repoRoot, dir, "package.json"), "utf8"),
      );
    const seen = new Set(["web", "@sokosumi/core"]);
    const queue = ["web", "@sokosumi/core"];
    while (queue.length > 0) {
      const name = queue.pop();
      const manifest = await readPackage(packageDir(name));
      const deps = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
      };
      for (const [dep, range] of Object.entries(deps)) {
        if (String(range).includes("workspace") && !seen.has(dep)) {
          seen.add(dep);
          queue.push(dep);
        }
      }
    }
    assert.ok(seen.size > 2);
    for (const name of seen) {
      assert.equal(
        isPreviewRelevantPath(`${packageDir(name)}/package.json`),
        true,
        `${name} (${packageDir(name)}) is a web/core dependency but is not preview-relevant`,
      );
    }
  });

  it("never path-filters PR-close cleanup", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/preview-deploy.yml"),
      "utf8",
    );
    const triggers = workflow.split(/^jobs:/m)[0];
    assert.match(triggers, /workflow_run:/);
    assert.match(triggers, /workflows:\s*\["PR closed", "PR synchronize"\]/);
    assert.doesNotMatch(triggers, /^\s+pull_request_target:/m);
    assert.doesNotMatch(triggers, /paths:/);
  });
});

describe("listPullRequestFiles", () => {
  it("returns one page of files without further requests", async () => {
    const calls = [];
    const files = await listPullRequestFiles({
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      pullNumber: 12,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => [{ filename: "docs/guide.md" }],
        };
      },
    });
    assert.deepEqual(
      files.map((file) => file.filename),
      ["docs/guide.md"],
    );
    assert.equal(calls.length, 1);
    const requested = new URL(calls[0]);
    assert.equal(requested.pathname, "/repos/acme/sokosumi/pulls/12/files");
  });

  it("follows pagination until a short page", async () => {
    const calls = [];
    const files = await listPullRequestFiles({
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      pullNumber: 12,
      perPage: 2,
      fetchImpl: async (url) => {
        calls.push(String(url));
        const page = Number(new URL(String(url)).searchParams.get("page"));
        return {
          ok: true,
          status: 200,
          json: async () =>
            page === 1
              ? [{ filename: "a.md" }, { filename: "b.md" }]
              : [{ filename: "apps/web/c.tsx" }],
        };
      },
    });
    assert.deepEqual(
      files.map((file) => file.filename),
      ["a.md", "b.md", "apps/web/c.tsx"],
    );
    assert.equal(calls.length, 2);
  });

  it("returns an empty list when the pull request has no files", async () => {
    const files = await listPullRequestFiles({
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      pullNumber: 12,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [],
      }),
    });
    assert.deepEqual(files, []);
  });

  it("stops paging once the GitHub file cap is reached", async () => {
    let calls = 0;
    const files = await listPullRequestFiles({
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      pullNumber: 12,
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: true,
          status: 200,
          json: async () =>
            Array.from({ length: 100 }, (_, index) => ({
              filename: `docs/page-${calls}-${index}.md`,
            })),
        };
      },
    });
    assert.equal(files.length, GITHUB_PR_FILES_LIMIT);
    assert.equal(calls, GITHUB_PR_FILES_LIMIT / 100);
    assert.equal(isTruncatedFileList(files), true);
  });

  it("flags only capped lists as truncated", () => {
    assert.equal(isTruncatedFileList([]), false);
    assert.equal(isTruncatedFileList(undefined), false);
    assert.equal(isTruncatedFileList([{ filename: "docs/guide.md" }]), false);
    assert.equal(
      isTruncatedFileList(
        Array.from({ length: GITHUB_PR_FILES_LIMIT - 1 }, () => ({
          filename: "docs/guide.md",
        })),
      ),
      false,
    );
    assert.equal(
      isTruncatedFileList(
        Array.from({ length: GITHUB_PR_FILES_LIMIT }, () => ({
          filename: "docs/guide.md",
        })),
      ),
      true,
    );
  });
});

describe("preview skip on /deploy", () => {
  function baseComment(overrides = {}) {
    return {
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      commentAuthor: "alice",
      repoId: 99,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: "abc", ref: "feat", repo: { id: 99 } },
        base: { repo: { id: 99 } },
      }),
      postComment: async () => {},
      addReaction: async () => {},
      ...overrides,
    };
  }

  it("skips with an explanatory comment when nothing is preview-relevant", async () => {
    const posted = [];
    const reactions = [];
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        listFiles: async () => [
          { filename: "docs/guide.md" },
          { filename: "README.md" },
        ],
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: "dpl", readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
        postComment: async (body) => {
          posted.push(body);
        },
        addReaction: async (content) => {
          reactions.push(content);
        },
      }),
    );
    assert.equal(result.kind, "skip");
    assert.deepEqual(created, []);
    assert.equal(posted.length, 1);
    assert.equal(posted[0], noPreviewChangesMessage());
    assert.deepEqual(reactions, ["eyes"]);
  });

  it("tells the commenter about --force when it skips", () => {
    assert.match(noPreviewChangesMessage(), /`\/deploy --force`/);
    assert.match(noPreviewChangesMessage(), /`\/deploy <sha>`/);
    assert.doesNotMatch(noPreviewChangesMessage(), /<network>/);
  });

  it("deploys what the network normally deploys with --force and says so", async () => {
    const posted = [];
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        commentBody: "/deploy mainnet --force",
        listFiles: async () => [],
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: `dpl_${input.target.app}`, readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
        postComment: async (body) => {
          posted.push(body);
        },
      }),
    );
    assert.equal(result.kind, "deploy");
    assert.deepEqual(
      created.map((input) => input.target.app),
      ["web", "core", "cmo"],
    );
    assert.equal(posted.length, 1);
    assert.match(posted[0], /--force/);
    assert.match(posted[0], /web, core, cmo on mainnet/);
  });

  it("still deploys with --force when the notice comment fails", async () => {
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        commentBody: "/deploy mainnet --force",
        listFiles: async () => [],
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: `dpl_${input.target.app}`, readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
        postComment: async () => {
          throw new Error("rate limited");
        },
      }),
    );
    assert.equal(result.kind, "deploy");
    assert.equal(created.length, 3);
  });

  it("posts nothing extra when --force was not needed", async () => {
    const posted = [];
    const result = await runPreviewDeployComment(
      baseComment({
        commentBody: "/deploy mainnet --force",
        listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
        prepareResources: async () => {},
        createDeployment: async (input) => ({
          id: `dpl_${input.target.app}`,
          readyState: "READY",
        }),
        pollDeployment: async (deployment) => deployment,
        postComment: async (body) => {
          posted.push(body);
        },
      }),
    );
    assert.equal(result.kind, "deploy");
    assert.deepEqual(posted, []);
  });

  it("refuses --force on a fork pull request before touching anything", async () => {
    const posted = [];
    const reactions = [];
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        commentBody: `/deploy mainnet --force ${FORK_SHA}`,
        readPullRequest: async () => ({
          state: "open",
          number: 12,
          head: { sha: FORK_SHA, ref: "feat", repo: { id: 2, fork: true } },
          base: { repo: { id: 99 } },
        }),
        listFiles: async () => [],
        prepareResources: async () => {
          throw new Error("must not prepare");
        },
        createDeployment: async (input) => {
          created.push(input);
          return { id: "dpl", readyState: "READY" };
        },
        postComment: async (body) => {
          posted.push(body);
        },
        addReaction: async (content) => {
          reactions.push(content);
        },
      }),
    );
    assert.equal(result.kind, "fork-force");
    assert.equal(posted.length, 1);
    assert.match(posted[0], /--force/);
    assert.match(posted[0], /fork/);
    assert.deepEqual(reactions, []);
    assert.deepEqual(created, []);
  });

  it("deploys when at least one package file changed", async () => {
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        listFiles: async () => [
          { filename: "docs/guide.md" },
          { filename: "packages/email/src/index.ts" },
        ],
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: `dpl_${input.target.app}`, readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
      }),
    );
    assert.equal(result.kind, "deploy");
    assert.equal(created.length, 3);
  });

  it("deploys conservatively when the file list hits the GitHub cap", async () => {
    const posted = [];
    const created = [];
    const result = await runPreviewDeployComment(
      baseComment({
        listFiles: async () =>
          Array.from({ length: GITHUB_PR_FILES_LIMIT }, (_, index) => ({
            filename: `docs/page-${index}.md`,
          })),
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: `dpl_${input.target.app}`, readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
        postComment: async (body) => {
          posted.push(body);
        },
      }),
    );
    assert.equal(result.kind, "deploy");
    assert.equal(created.length, 3);
    assert.deepEqual(posted, []);
  });

  it("comments when listing PR files fails", async () => {
    const posted = [];
    const reactions = [];
    await assert.rejects(
      () =>
        runPreviewDeployComment(
          baseComment({
            listFiles: async () => {
              throw new Error("rate limited");
            },
            postComment: async (body) => {
              posted.push(body);
            },
            addReaction: async (content) => {
              reactions.push(content);
            },
          }),
        ),
      /rate limited/,
    );
    assert.match(posted[0], /Preview deploy failed: rate limited/);
    assert.deepEqual(reactions, ["eyes"]);
  });
});

describe("git preview policy", () => {
  it("enables automatic git deployments for main only", async () => {
    for (const app of ["web", "core"]) {
      const config = JSON.parse(
        await readFile(path.join(repoRoot, "apps", app, "vercel.json"), "utf8"),
      );
      assert.deepEqual(config.git.deploymentEnabled, GIT_DEPLOYMENT_ENABLED);
    }
  });

  it("runs only manual deploys and serializes trusted cleanup with reset", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/preview-deploy.yml"),
      "utf8",
    );
    assert.match(workflow, /types: \[created\]/);
    assert.match(workflow, /workflows:\s*\["PR closed", "PR synchronize"\]/);
    assert.doesNotMatch(workflow, /types:.*opened/);
    assert.doesNotMatch(workflow, /^\s+pull_request_target:/m);
    assert.match(workflow, /schedule:/);
    for (const jobId of [
      "comment",
      "reset-db",
      "closed",
      "renew",
      "reconcile",
    ]) {
      const job = jobBlock(workflow, jobId);
      assert.match(
        checkoutStep(job, jobId),
        /ref:.*github\.event\.repository\.default_branch/,
      );
      assert.match(job, /persist-credentials: false/);
      assert.match(job, /environment: preview-database/);
      assert.match(job, /queue: max/);
      assert.match(job, /cancel-in-progress: false/);
      assert.match(job, /group:.*github\.workflow/);
      assert.match(job, /secrets\.NEON_API_KEY/);
      assert.doesNotMatch(job, /ref:.*pull_request\.head/);
    }
    const renew = jobBlock(workflow, "renew");
    assert.match(
      renew,
      /workflow_run\.path == '\.github\/workflows\/pr-synchronize\.yml'/,
    );
    assert.match(renew, /preview-lifecycle\.ts renew/);
    assert.doesNotMatch(renew, /vercel-deploy\.mjs/);
    const closed = jobBlock(workflow, "closed");
    assert.match(
      closed,
      /workflow_run\.path == '\.github\/workflows\/pr-closed\.yml'/,
    );
    assert.doesNotMatch(closed, /issues: write/);
    // run-name overrides workflow_run.name on both signals.
    assert.doesNotMatch(renew, /workflow_run\.name ==/);
    assert.doesNotMatch(closed, /workflow_run\.name ==/);
    const reconcile = jobBlock(workflow, "reconcile");
    assert.match(reconcile, /group:.*matrix\.pr/);
    assert.match(jobBlock(workflow, "comment"), /!\(startsWith/);
  });

  it("does not deploy production from GitHub Actions", () => {
    assert.equal(
      existsSync(
        path.join(repoRoot, ".github/workflows/production-deploy.yml"),
      ),
      false,
    );
  });
});

describe("the frozen Preprod", () => {
  function runComment(commentBody, { permission = "write", files } = {}) {
    const posted = [];
    const reactions = [];
    const created = [];
    const prepared = [];
    const pointed = [];
    const result = runPreviewDeployComment({
      commentBody,
      isPullRequest: true,
      commentAuthor: "alice",
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => permission,
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: FORK_SHA, ref: "feat/x", repo: { id: 1 } },
        base: { repo: { id: 1 } },
      }),
      listFiles: async () => files ?? [{ filename: "apps/web/app/page.tsx" }],
      pointBranch: async (input) => {
        pointed.push(input);
      },
      prepareResources: async (_options, targets) => {
        prepared.push(targets);
      },
      createDeployment: async (input) => {
        created.push(input);
        return { id: `dpl_${input.target.app}`, readyState: "READY" };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async (body) => {
        posted.push(body);
      },
      addReaction: async (content) => {
        reactions.push(content);
      },
    });
    return { result, posted, reactions, created, prepared, pointed };
  }

  const PREPROD_ONLY = [
    "/deploy preprod",
    "/Deploy PREPROD",
    "/deploy preprod --force",
    "/deploy --force preprod",
    `/deploy preprod ${FORK_SHA}`,
    `/deploy preprod --force ${FORK_SHA}`,
    "/deploy preprod preprod",
  ];

  for (const body of PREPROD_ONLY) {
    it(`answers \`${body}\` on the pull request and deploys nothing`, async () => {
      const run = runComment(body);
      assert.equal((await run.result).kind, "preprod-frozen");
      assert.equal(run.posted.length, 1);
      assert.match(run.posted[0], /old Preprod is frozen/);
      assert.match(run.posted[0], /Nothing was deployed/);
      assert.deepEqual(run.reactions, []);
      assert.deepEqual(run.created, []);
      assert.deepEqual(run.prepared, []);
      assert.deepEqual(run.pointed, []);
    });
  }

  it("answers before the changed-files check, so an empty PR still gets the Preprod message", async () => {
    const run = runComment("/deploy preprod --force", { files: [] });
    assert.equal((await run.result).kind, "preprod-frozen");
    assert.equal(run.posted.length, 1);
    assert.doesNotMatch(run.posted[0], /No preview deployment/);
    assert.deepEqual(run.created, []);
  });

  it("still refuses a commenter without write access first", async () => {
    const run = runComment("/deploy preprod", { permission: "read" });
    assert.equal((await run.result).kind, "denied");
    assert.match(run.posted[0], /write access/i);
    assert.deepEqual(run.created, []);
  });

  for (const body of ["/deploy mainnet preprod", "/deploy preprod MAINNET"]) {
    it(`deploys Mainnet only for \`${body}\` and says Preprod was skipped`, async () => {
      const run = runComment(body);
      assert.equal((await run.result).kind, "deploy");
      assert.equal(run.posted.length, 1);
      assert.match(run.posted[0], /old Preprod is frozen/);
      assert.match(run.posted[0], /Mainnet part of this command continues/);
      assert.deepEqual(
        run.created.map(
          (input) => `${input.target.network}:${input.target.app}`,
        ),
        ["mainnet:web", "mainnet:core", "mainnet:cmo"],
      );
      assert.deepEqual(
        run.prepared[0].map((target) => target.network),
        ["mainnet", "mainnet", "mainnet"],
      );
      assert.deepEqual(run.reactions, ["eyes", "rocket"]);
    });
  }

  for (const body of [
    "/deploy mainnet preprod",
    "/deploy mainnet preprod --force",
    `/deploy preprod mainnet ${FORK_SHA}`,
  ]) {
    it(`still deploys Mainnet for \`${body}\` when the frozen notice fails with a 502`, async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const created = [];
      const reactions = [];
      const result = await runPreviewDeployComment({
        commentBody: body,
        isPullRequest: true,
        commentAuthor: "alice",
        issueNumber: 12,
        repoId: 1,
        readPermission: async () => "write",
        readPullRequest: async () => ({
          state: "open",
          number: 12,
          head: { sha: FORK_SHA, ref: "feat/x", repo: { id: 1 } },
          base: { repo: { id: 1 } },
        }),
        listFiles: async () => [{ filename: "apps/web/app/page.tsx" }],
        prepareResources: async () => {},
        createDeployment: async (input) => {
          created.push(input);
          return { id: `dpl_${input.target.app}`, readyState: "READY" };
        },
        pollDeployment: async (deployment) => deployment,
        postComment: async () => {
          throw new Error("GitHub 502: {}");
        },
        addReaction: async (content) => {
          reactions.push(content);
        },
      });
      assert.equal(result.kind, "deploy");
      assert.deepEqual(
        created.map((input) => `${input.target.network}:${input.target.app}`),
        ["mainnet:web", "mainnet:core", "mainnet:cmo"],
      );
      assert.deepEqual(reactions, ["eyes", "rocket"]);
      assert.match(
        String(warn.mock.calls[0][0]),
        /Preprod frozen comment failed: GitHub 502/,
      );
    });
  }

  it("keeps the normal Mainnet guards when the frozen notice fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const created = [];
    const posted = [];
    const result = await runPreviewDeployComment({
      commentBody: "/deploy mainnet preprod",
      isPullRequest: true,
      commentAuthor: "alice",
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "closed",
        number: 12,
        head: { sha: FORK_SHA, ref: "feat/x", repo: { id: 1 } },
        base: { repo: { id: 1 } },
      }),
      createDeployment: async (input) => {
        created.push(input);
      },
      postComment: async (body) => {
        if (/frozen/.test(body)) throw new Error("GitHub 502: {}");
        posted.push(body);
      },
    });
    assert.equal(result.kind, "closed");
    assert.deepEqual(posted, [
      "Preview commands require an open pull request.",
    ]);
    assert.deepEqual(created, []);
  });

  it("keeps a plain `/deploy mainnet` free of any Preprod message", async () => {
    const run = runComment("/deploy mainnet");
    assert.equal((await run.result).kind, "deploy");
    assert.deepEqual(run.posted, []);
    assert.deepEqual(
      run.created.map((input) => input.target.network),
      ["mainnet", "mainnet", "mainnet"],
    );
  });

  it("deploys nothing for a Preprod comment on a fork pull request", async () => {
    const posted = [];
    const created = [];
    const result = await runPreviewDeployComment({
      commentBody: `/deploy preprod ${FORK_SHA}`,
      isPullRequest: true,
      commentAuthor: "alice",
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => "write",
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: { sha: FORK_SHA, ref: "main", repo: { id: 2, fork: true } },
        base: { repo: { id: 1 } },
      }),
      listFiles: async () => [{ filename: "apps/web/app/page.tsx" }],
      pointBranch: async () => {
        throw new Error("must not point a branch");
      },
      prepareResources: async () => {
        throw new Error("must not prepare");
      },
      createDeployment: async (input) => {
        created.push(input);
      },
      postComment: async (body) => {
        posted.push(body);
      },
    });
    assert.equal(result.kind, "preprod-frozen");
    assert.equal(posted.length, 1);
    assert.deepEqual(created, []);
  });
});

describe("the preview workflow", () => {
  it("no longer reads the old Preprod Neon project", async () => {
    const workflow = await readFile(
      path.join(repoRoot, ".github/workflows/preview-deploy.yml"),
      "utf8",
    );
    assert.doesNotMatch(workflow, /NEON_PREVIEW_PROJECT_ID_PREPROD/);
  });
});

// Ticket 39-1: `/deploy` and `/reset-db` take no Network word.
describe("the command grammar", () => {
  const SHORT_SHA = FORK_SHA.slice(1);
  const WORD_SETS = [
    [],
    ["mainnet"],
    ["all"],
    ["preprod"],
    ["mainnet", "preprod"],
    ["staging"],
    [SHORT_SHA],
  ];
  const SHA_SETS = [
    [],
    [FORK_SHA],
    [FORK_SHA, FORK_SHA],
    [FORK_SHA, STALE_SHA],
  ];
  const FLAG_SETS = [[], [FORCE_FLAG], [RESET_DB_FLAG]];

  function permutations(items) {
    if (items.length <= 1) return [items];
    return items.flatMap((item, index) =>
      permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
        (rest) => [item, ...rest],
      ),
    );
  }

  /** The one rule: what the parser must answer for a first line. */
  function expected(command, words, shas, flags) {
    const known = new Set(["mainnet", "preprod"]);
    const usable = new Set(command === "/deploy" ? [FORCE_FLAG] : []);
    const distinct = new Set(words);
    if (
      flags.some((flag) => !usable.has(flag)) ||
      new Set(shas).size > 1 ||
      (distinct.size === 0 && shas.length > 1) ||
      [...distinct].some((word) => word !== "all" && !known.has(word)) ||
      (distinct.has("all") && distinct.size > 1)
    ) {
      return { kind: "usage" };
    }
    const networks =
      distinct.size === 0 || distinct.has("all")
        ? ["mainnet"]
        : ["mainnet", "preprod"].filter((network) => distinct.has(network));
    return {
      kind: "run",
      networks,
      sha: shas[0] ?? null,
      ...(flags.includes(FORCE_FLAG) ? { force: true } : {}),
    };
  }

  it("answers every command x Network words x SHAs x flags x token order by one rule", () => {
    let cases = 0;
    for (const command of ["/deploy", "/reset-db"]) {
      for (const words of WORD_SETS) {
        for (const shas of SHA_SETS) {
          for (const flags of FLAG_SETS) {
            for (const order of permutations([...words, ...shas, ...flags])) {
              const line = [command, ...order].join(" ");
              assert.deepEqual(
                parseNetworkCommand(line, command, {
                  allowForce: command === "/deploy",
                }),
                expected(command, words, shas, flags),
                line,
              );
              cases += 1;
            }
          }
        }
      }
    }
    assert.ok(cases > 2_000, `only ${cases} cases`);
  });

  it("knows exactly the flags and Network words this grammar lists", async () => {
    // A new flag or Network word fails here until the lists above, and the
    // rule, have a row for it.
    const sources = await Promise.all(
      ["vercel-deploy.mjs", "preview-db-reset.mjs"].map((file) =>
        readFile(path.join(import.meta.dirname, file), "utf8"),
      ),
    );
    const flags = sources
      .flatMap((source) => [
        ...source.matchAll(/export const \w+_FLAG = "(--[a-z-]+)"/g),
      ])
      .map((match) => match[1]);
    assert.deepEqual(flags.sort(), [FORCE_FLAG, RESET_DB_FLAG].sort());
    assert.match(
      sources[0],
      /const NETWORKS = \["mainnet", "preprod"\];/,
      "a new Network word needs a row in WORD_SETS and in expected()",
    );
  });

  it("ignores a comment whose first token is not the command", () => {
    for (const body of [
      "please /deploy",
      "please\n/deploy",
      "/deploy-mainnet",
      "/deployment",
      "x/deploy",
      "",
      "\n/deploy",
    ]) {
      assert.deepEqual(parseNetworkCommand(body, "/deploy"), {
        kind: "ignore",
      });
    }
    assert.deepEqual(parseNetworkCommand("/reset-dbx", "/reset-db"), {
      kind: "ignore",
    });
  });
});

describe("every printed command is a command the parser runs", () => {
  function asComment(example) {
    return example.replace("<sha>", FORK_SHA);
  }

  /** What the workflow does with the example's first line. */
  function parseAsJob(example) {
    const body = asComment(example);
    const stripped = stripResetDbFlag(body) ?? body;
    const command = stripped.split(/\s+/)[0];
    return parseNetworkCommand(stripped, command, {
      allowForce: command === "/deploy",
    });
  }

  it("runs each exported example", () => {
    const examples = [
      ...Object.values(DEPLOY_EXAMPLES),
      ...Object.values(RESET_DB_EXAMPLES),
    ];
    assert.ok(examples.length >= 5);
    for (const example of examples) {
      const parsed = parseAsJob(example);
      assert.equal(parsed.kind, "run", example);
      assert.deepEqual(parsed.networks, ["mainnet"], example);
    }
  });

  it("runs each command the texts print in backticks", () => {
    const texts = [
      usageMessage(),
      resetUsageMessage(),
      preprodFrozenMessage(true),
      preprodFrozenMessage(false),
      noPreviewChangesMessage(),
      forcedPreviewMessage(deployTargets(["mainnet"])),
    ];
    let printed = 0;
    for (const text of texts) {
      for (const [, span] of text.matchAll(/`(\/(?:deploy|reset-db)[^`]*)`/g)) {
        const parsed = parseAsJob(span);
        assert.equal(parsed.kind, "run", `${span} in: ${text}`);
        printed += 1;
      }
    }
    assert.ok(printed >= 8, `only ${printed} printed commands`);
  });

  it("prints every example in the usage text of its command", () => {
    for (const example of Object.values(DEPLOY_EXAMPLES)) {
      assert.ok(usageMessage().includes(`\`${example}\``), example);
    }
    for (const example of Object.values(RESET_DB_EXAMPLES)) {
      assert.ok(resetUsageMessage().includes(`\`${example}\``), example);
    }
  });
});

describe("the /deploy state table", () => {
  const HEAD = FORK_SHA;
  const MAINNET_APPS = ["mainnet:web", "mainnet:core", "mainnet:cmo"];

  function run(body, { fork = false, permission = "write", files } = {}) {
    const record = {
      posted: [],
      reactions: [],
      created: [],
      prepared: [],
      pointed: [],
    };
    const result = runPreviewDeployComment({
      commentBody: body,
      isPullRequest: true,
      commentAuthor: "alice",
      issueNumber: 12,
      repoId: 1,
      readPermission: async () => permission,
      readPullRequest: async () => ({
        state: "open",
        number: 12,
        head: {
          sha: HEAD,
          ref: "feat/x",
          repo: fork ? { id: 2, fork: true } : { id: 1 },
        },
        base: { repo: { id: 1 } },
      }),
      listFiles: async () => files ?? [{ filename: "apps/web/app/page.tsx" }],
      pointBranch: async (input) => {
        record.pointed.push(input.sha);
      },
      prepareResources: async (_options, targets) => {
        record.prepared.push(
          targets.map((target) => `${target.network}:${target.app}`),
        );
      },
      createDeployment: async (input) => {
        record.created.push(`${input.target.network}:${input.target.app}`);
        return { id: `dpl_${input.target.app}`, readyState: "READY" };
      },
      pollDeployment: async (deployment) => deployment,
      postComment: async (comment) => {
        record.posted.push(comment);
      },
      addReaction: async (content) => {
        record.reactions.push(content);
      },
      upsertPreviewComment: async () => {},
    });
    return result.then((outcome) => ({ outcome, ...record }));
  }

  function assertNothingDone(got) {
    assert.deepEqual(got.created, []);
    assert.deepEqual(got.prepared, []);
    assert.deepEqual(got.pointed, []);
    assert.deepEqual(got.reactions, []);
  }

  const NETWORK_FORMS = ["", " mainnet", " all", " ALL"];

  for (const form of NETWORK_FORMS) {
    describe(`\`/deploy${form}\``, () => {
      it("runs on a same-repository pull request, with or without the head SHA", async () => {
        for (const body of [`/deploy${form}`, `/deploy${form} ${HEAD}`]) {
          const got = await run(body);
          assert.equal(got.outcome.kind, "deploy", body);
          assert.deepEqual(got.created, MAINNET_APPS, body);
          assert.deepEqual(got.prepared, [MAINNET_APPS], body);
          assert.deepEqual(got.reactions, ["eyes", "rocket"], body);
          // `all` no longer posts the frozen note.
          assert.deepEqual(got.posted, [], body);
        }
      });

      it("asks a fork pull request for the head SHA and deploys nothing", async () => {
        const got = await run(`/deploy${form}`, { fork: true });
        assert.equal(got.outcome.kind, "sha-required");
        assert.equal(got.posted.length, 1);
        assert.ok(got.posted[0].includes("`/deploy <sha>`"));
        assert.ok(!got.posted[0].includes(HEAD));
        assertNothingDone(got);
      });

      it("runs a fork pull request at the head SHA, from our preview branch", async () => {
        const got = await run(`/deploy${form} ${HEAD}`, { fork: true });
        assert.equal(got.outcome.kind, "deploy");
        assert.deepEqual(got.pointed, [HEAD]);
        assert.deepEqual(got.created, MAINNET_APPS);
        assert.deepEqual(got.reactions, ["eyes", "rocket"]);
      });

      it("refuses a SHA that is not the head commit, on both kinds of pull request", async () => {
        for (const fork of [false, true]) {
          const got = await run(`/deploy${form} ${STALE_SHA}`, { fork });
          assert.equal(got.outcome.kind, "sha-mismatch");
          assert.equal(got.posted.length, 1);
          assert.ok(got.posted[0].includes("is not this pull request's head"));
          assert.ok(!got.posted[0].includes(HEAD));
          assertNothingDone(got);
        }
      });
    });
  }

  describe("`--force`", () => {
    for (const body of ["/deploy --force", "/deploy mainnet --force"]) {
      it(`runs \`${body}\` on a pull request with no app path changed`, async () => {
        const got = await run(body, { files: [{ filename: "docs/guide.md" }] });
        assert.equal(got.outcome.kind, "deploy");
        assert.deepEqual(got.created, MAINNET_APPS);
        assert.deepEqual(got.posted, [
          forcedPreviewMessage(
            deployTargets(["mainnet"], ["web", "core", "cmo"]),
          ),
        ]);
      });

      it(`keeps the flag on a fork for \`${body}\`: refused before anything runs`, async () => {
        const got = await run(body, { fork: true });
        assert.equal(got.outcome.kind, "fork-force");
        assert.equal(got.posted.length, 1);
        assertNothingDone(got);
      });
    }

    it("still says no preview when the flag is missing and nothing changed", async () => {
      const got = await run("/deploy", {
        files: [{ filename: "docs/guide.md" }],
      });
      assert.equal(got.outcome.kind, "skip");
      assert.deepEqual(got.posted, [noPreviewChangesMessage()]);
      assert.deepEqual(got.created, []);
    });
  });

  describe("the frozen Preprod", () => {
    for (const fork of [false, true]) {
      const kind = fork ? "a fork" : "a same-repository";
      it(`answers \`/deploy preprod\` on ${kind} pull request and does nothing`, async () => {
        for (const body of ["/deploy preprod", `/deploy preprod ${HEAD}`]) {
          const got = await run(body, { fork });
          assert.equal(got.outcome.kind, "preprod-frozen");
          assert.deepEqual(got.posted, [preprodFrozenMessage(false)]);
          assertNothingDone(got);
        }
        assert.match(
          preprodFrozenMessage(false),
          /Comment `\/deploy` for a preview/,
        );
      });
    }

    it("says the rest continues for `/deploy mainnet preprod`, then runs row 1", async () => {
      const got = await run("/deploy mainnet preprod");
      assert.equal(got.outcome.kind, "deploy");
      assert.deepEqual(got.posted, [preprodFrozenMessage(true)]);
      assert.deepEqual(got.created, MAINNET_APPS);
    });

    it("says the rest continues on a fork, then asks for the SHA", async () => {
      const got = await run("/deploy mainnet preprod", { fork: true });
      assert.equal(got.outcome.kind, "sha-required");
      assert.equal(got.posted.length, 2);
      assert.equal(got.posted[0], preprodFrozenMessage(true));
      assert.ok(got.posted[1].includes("`/deploy <sha>`"));
      assertNothingDone(got);
      const ran = await run(`/deploy mainnet preprod ${HEAD}`, { fork: true });
      assert.equal(ran.outcome.kind, "deploy");
      assert.deepEqual(ran.posted, [preprodFrozenMessage(true)]);
    });
  });

  describe("usage and silence", () => {
    const USAGE = [
      "/deploy staging",
      "/deploy mainnet please",
      "/deploy both",
      "/deploy this later",
      `/deploy ${HEAD} ${STALE_SHA}`,
      `/deploy mainnet ${HEAD} ${STALE_SHA}`,
      `/deploy ${HEAD.slice(1)}`,
      "/deploy --reset-db",
      "/deploy all mainnet",
      "/deploy --force --force please",
    ];
    for (const body of USAGE) {
      for (const fork of [false, true]) {
        it(`answers \`${body}\` with usage on ${fork ? "a fork" : "a same-repository"} pull request`, async () => {
          const got = await run(body, { fork });
          assert.equal(got.outcome.kind, "usage");
          assert.deepEqual(got.posted, [usageMessage()]);
          assertNothingDone(got);
        });
      }
    }

    for (const body of [
      "please /deploy",
      "please\n/deploy",
      "/deploy-mainnet",
      "/deployment",
      "",
    ]) {
      it(`ignores \`${JSON.stringify(body)}\`: no reply, no reaction`, async () => {
        for (const fork of [false, true]) {
          const got = await run(body, { fork });
          assert.equal(got.outcome.kind, "ignore");
          assert.deepEqual(got.posted, []);
          assertNothingDone(got);
        }
      });
    }
  });

  describe("write permission", () => {
    for (const body of [
      "/deploy",
      "/deploy mainnet",
      `/deploy ${HEAD}`,
      "/deploy --force",
      "/deploy staging",
    ]) {
      it(`refuses \`${body}\` for a commenter without write access, as before`, async () => {
        for (const permission of ["read", "triage", "none"]) {
          const got = await run(body, { permission });
          assert.equal(got.outcome.kind, "denied");
          assert.deepEqual(got.posted, [
            "Only people with write access to this repository can trigger preview deployments.",
          ]);
          assertNothingDone(got);
        }
      });
    }
  });
});

describe("preview window credential ordering", () => {
  for (const eventName of [
    "issue_comment",
    "workflow_run",
    "schedule",
    "workflow_dispatch",
  ]) {
    for (const value of [
      undefined,
      "",
      "2026-12-09T11:42Z",
      "invalid",
      " ",
      "\n",
    ]) {
      it(`${eventName} with ${JSON.stringify(value)} reads the Vercel token only when its path is not paused`, async () => {
        const paused = eventName === "issue_comment" && Boolean(value);
        const directory = mkdtempSync(path.join(tmpdir(), "preview-window-"));
        const eventPath = path.join(directory, "event.json");
        writeFileSync(eventPath, JSON.stringify({ repository: { id: 99 } }));
        const reads = [];
        const env = {
          GITHUB_EVENT_NAME: eventName,
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_REPOSITORY: "owner/repo",
          NETWORK_SWITCH_WINDOW_UNTIL: value,
          get VERCEL_TOKEN() {
            reads.push("vercel");
            if (paused) throw new Error("Vercel token read while paused");
            return "vercel-key";
          },
          get NEON_API_KEY() {
            throw new Error("Neon key read in context");
          },
        };
        try {
          const context = await readActionsContext(env);
          if (paused) {
            assert.deepEqual(reads, []);
            assert.equal(context.vercelToken, undefined);
          } else {
            assert.ok(reads.length > 0);
            assert.equal(context.vercelToken, "vercel-key");
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      });
    }
  }
});
