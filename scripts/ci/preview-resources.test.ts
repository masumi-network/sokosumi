import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

import { runResetDbJobComment } from "./preview-db-reset.mjs";

import {
  cleanupClosedPreview,
  previewCleanupInventory,
  renewOpenPreview,
  resolvePreviewPullNumber,
} from "./preview-lifecycle.ts";
import { preparePreviewResources, vercelRequest } from "./preview-resources.ts";
import { deployTargets, runPreviewDeployComment } from "./vercel-deploy.mjs";

interface Branch {
  id: string;
  name: string;
  default: boolean;
  protected: boolean;
  parent_id?: string;
  expires_at?: string;
}

const PREVIEW_HOST = "ep-preview.c-5.us-east-2.aws.neon.tech";
const PREVIEW_POOLED_URL = `postgresql://role:secret@ep-preview-pooler.c-5.us-east-2.aws.neon.tech/db`;
const PREVIEW_DIRECT_URL = `postgresql://role:secret@${PREVIEW_HOST}/db`;

function setup() {
  const calls: { url: URL; method: string; body: Record<string, string> }[] =
    [];
  const branches: Branch[] = [
    { id: "br-production", name: "main", default: true, protected: true },
  ];
  const envs: Record<string, unknown>[] = [];
  const deployments: Record<string, unknown>[] = [];
  const gitRefs: { ref: string }[] = [];
  const pull = {
    number: 7,
    state: "open",
    head: { ref: "feat/x", sha: "abc", repo: { id: 99 } },
    base: { repo: { id: 99 } },
  };
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = JSON.parse(String(init.body ?? "{}"));
    calls.push({ url, method, body });
    const json = (value: unknown) => Response.json(value);
    if (url.host === "api.github.com")
      return json(
        url.pathname.includes("/git/matching-refs/") ? gitRefs : pull,
      );
    if (url.host === "console.neon.tech") {
      if (url.pathname.endsWith("/branches")) {
        if (method === "POST") {
          const branch = {
            id: "br-preview",
            default: false,
            protected: false,
            ...body.branch,
          };
          branches.push(branch);
          return json({ branch });
        }
        const search = url.searchParams.get("search") ?? "";
        return json({
          branches: branches.filter(
            (branch) =>
              branch.name.includes(search) &&
              (!url.pathname.includes("neon-preprod") || branch.default),
          ),
        });
      }
      if (url.pathname.endsWith("/connection_uri")) {
        assert.equal(url.searchParams.get("branch_id"), "br-preview");
        return json({
          uri:
            url.searchParams.get("pooled") === "true"
              ? PREVIEW_POOLED_URL
              : PREVIEW_DIRECT_URL,
        });
      }
      if (url.pathname.endsWith("/branches/br-preview/endpoints")) {
        return json({
          endpoints: [
            { branch_id: "br-preview", type: "read_write", host: PREVIEW_HOST },
          ],
        });
      }
      if (url.pathname.endsWith("/restore")) return json({ operations: [] });
      const index = branches.findIndex((branch) =>
        url.pathname.endsWith(`/${branch.id}`),
      );
      assert.notEqual(index, -1, url.pathname);
      if (method === "DELETE") branches.splice(index, 1);
      else if (method === "PATCH") {
        assert.deepEqual(Object.keys(body), ["branch"]);
        assert.equal(typeof body.branch.expires_at, "string");
        Object.assign(branches[index], body.branch);
      } else assert.fail(`Unexpected Neon call ${method} ${url.pathname}`);
      return json({});
    }
    if (url.pathname.endsWith("/env")) {
      if (method === "GET") return json({ envs });
      assert.equal(url.searchParams.get("upsert"), "true");
      const index = envs.findIndex(
        (env) => env.key === body.key && env.gitBranch === body.gitBranch,
      );
      const env = { id: `env-${body.key}`, ...body };
      if (index < 0) envs.push(env);
      else envs[index] = env;
      return json({ created: env });
    }
    if (url.pathname === "/v7/deployments") return json({ deployments });
    if (url.pathname === "/v13/deployments" && method === "POST") {
      const deployment = {
        id: `dpl-${deployments.length}`,
        uid: `dpl-${deployments.length}`,
        readyState: "READY",
        target: "preview",
        ...body,
      };
      deployments.push(deployment);
      return json(deployment);
    }
    if (method === "DELETE") return json({});
    assert.fail(`Unexpected Vercel call ${method} ${url.pathname}`);
  };
  const options = {
    repoId: 99,
    pullNumber: 7,
    ref: "feat/x",
    repoOwner: "owner",
    repoName: "repo",
    vercelToken: "vercel-key",
    teamId: "team-test",
    githubToken: "github-key",
    neonEnv: {
      NEON_API_KEY: "neon-key",
      NEON_PREVIEW_PROJECT_ID_PREPROD: "neon-preprod",
      NEON_PREVIEW_PROJECT_ID_MAINNET: "neon-mainnet",
    },
    neonFetchImpl: fetchImpl,
    fetchImpl,
  };
  return { options, calls, branches, envs, deployments, pull, gitRefs };
}

test("an unknown word after /deploy replies with help without touching Neon or Vercel", async () => {
  const { options, calls } = setup();
  const comments: string[] = [];
  const result = await runPreviewDeployComment({
    ...options,
    commentBody: "/deploy staging",
    isPullRequest: true,
    readPermission: async () => "write",
    postComment: async (body: string) => {
      comments.push(body);
    },
  });
  assert.equal(result.kind, "usage");
  assert.match(comments[0], /Usage: `\/deploy`/);
  assert.deepEqual(calls, []);
});

test("new commits renew an existing preview for 24 hours without deploying", async () => {
  const { options, branches, calls } = setup();
  branches.push({
    id: "br-preview",
    name: "preview/gh-99-pr-7",
    parent_id: "br-production",
    default: false,
    protected: false,
    expires_at: new Date(Date.now() + 1000).toISOString(),
  });
  assert.deepEqual(await renewOpenPreview(options), {
    kind: "renew",
    branches: 1,
  });
  const remaining = Date.parse(branches[1].expires_at ?? "") - Date.now();
  assert.ok(
    remaining > 23.99 * 60 * 60 * 1000 && remaining <= 24 * 60 * 60 * 1000,
  );
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 1);
  assert.ok(calls.every((call) => ["GET", "PATCH"].includes(call.method)));
  assert.ok(!calls.some((call) => call.url.host === "api.vercel.com"));
  // The frozen Preprod gets no renewal: its branches expire on their own.
  assert.ok(!calls.some((call) => call.url.pathname.includes("neon-preprod")));
});

test("commits do not create previews when none exist or the database expired", async () => {
  const { options, calls } = setup();
  assert.deepEqual(await renewOpenPreview(options), {
    kind: "renew",
    branches: 0,
  });
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("queued commit renewals skip closed and fork PRs", async () => {
  for (const state of ["closed", "fork"]) {
    const { options, calls, pull } = setup();
    if (state === "closed") pull.state = "closed";
    else pull.head.repo.id = 100;
    assert.deepEqual(await renewOpenPreview(options), { kind: "skip" });
    assert.ok(calls.every((call) => call.url.host === "api.github.com"));
  }
});

test("renewal tolerates native expiry deleting a branch after lookup", async () => {
  const { options, branches } = setup();
  branches.push({
    id: "br-preview",
    name: "preview/gh-99-pr-7",
    parent_id: "br-production",
    default: false,
    protected: false,
  });
  const neonFetchImpl: typeof fetch = (input, init) =>
    init?.method === "PATCH"
      ? Promise.resolve(
          Response.json({ message: "Branch not found" }, { status: 404 }),
        )
      : options.neonFetchImpl(input, init);
  assert.deepEqual(await renewOpenPreview({ ...options, neonFetchImpl }), {
    kind: "renew",
    branches: 0,
  });
});

test("/deploy mainnet provisions mainnet before deployment and reuses its DB on the next request", async () => {
  const { options, calls, branches, envs, deployments, pull } = setup();
  const command = {
    ...options,
    commentBody: "/deploy mainnet",
    isPullRequest: true,
    commentAuthor: "alice",
    readPermission: async () => "write",
    readPullRequest: async () => pull,
    listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
    postComment: async () => {},
    addReaction: async () => {},
  };
  await runPreviewDeployComment(command);
  await runPreviewDeployComment(command);
  assert.equal(branches.length, 2);
  assert.equal(branches[1].name, "preview/gh-99-pr-7");
  const remaining = Date.parse(branches[1].expires_at ?? "") - Date.now();
  assert.ok(
    remaining > 23.99 * 60 * 60 * 1000 && remaining <= 24 * 60 * 60 * 1000,
  );
  assert.equal(deployments.length, 6);
  assert.equal(envs.length, 2);
  assert.ok(
    envs.every(
      (env) =>
        env.gitBranch === "feat/x" &&
        JSON.stringify(env.target) === '["preview"]',
    ),
  );
  assert.equal(
    envs.find((env) => env.key === "DATABASE_URL_UNPOOLED")?.value,
    PREVIEW_DIRECT_URL,
  );
  assert.equal(
    envs.find((env) => env.key === "DATABASE_URL")?.value,
    PREVIEW_POOLED_URL,
  );
  assert.ok(
    deployments.every(
      (deployment) =>
        JSON.stringify(deployment.meta) ===
        '{"sokosumiPreviewRepo":"99","sokosumiPreviewPr":"7"}',
    ),
  );
  const firstDeploy = calls.findIndex(
    (call) => call.url.pathname === "/v13/deployments",
  );
  const endpointLookup = calls.findIndex((call) =>
    call.url.pathname.endsWith("/branches/br-preview/endpoints"),
  );
  const firstEnvWrite = calls.findIndex(
    (call) => call.method === "POST" && call.url.pathname.endsWith("/env"),
  );
  assert.ok(endpointLookup >= 0 && endpointLookup < firstEnvWrite);
  assert.equal(
    calls
      .slice(0, firstDeploy)
      .filter(
        (call) => call.method === "POST" && call.url.pathname.endsWith("/env"),
      ).length,
    2,
  );
  assert.ok(!calls.some((call) => call.url.pathname.includes("neon-preprod")));
  assert.ok(
    !calls.some(
      (call) =>
        call.method === "POST" && call.url.pathname.endsWith("/restore"),
    ),
  );
});

for (const pooled of [true, false]) {
  const key = pooled ? "DATABASE_URL" : "DATABASE_URL_UNPOOLED";
  test(`provision with ${key} from another branch refuses before writing either URL`, async () => {
    const { options, calls, envs } = setup();
    const neonFetchImpl: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      if (
        url.pathname.endsWith("/connection_uri") &&
        url.searchParams.get("pooled") === String(pooled)
      ) {
        const uri = (pooled ? PREVIEW_POOLED_URL : PREVIEW_DIRECT_URL).replace(
          "ep-preview",
          "ep-other",
        );
        return Promise.resolve(Response.json({ uri }));
      }
      return options.neonFetchImpl(input, init);
    };
    await assert.rejects(
      preparePreviewResources(
        { ...options, neonFetchImpl },
        deployTargets(["mainnet"]),
      ),
      new RegExp(
        `${key} does not match the read-write endpoint of Neon branch "preview/gh-99-pr-7"`,
      ),
    );
    assert.deepEqual(envs, []);
    assert.ok(
      !calls.some(
        (call) => call.method === "POST" && call.url.host === "api.vercel.com",
      ),
    );
  });
}

test("provision refuses an endpoint response belonging to another branch", async () => {
  const { options, envs } = setup();
  const neonFetchImpl: typeof fetch = (input, init) =>
    String(input).endsWith("/branches/br-preview/endpoints")
      ? Promise.resolve(
          Response.json({
            endpoints: [
              { branch_id: "br-other", type: "read_write", host: PREVIEW_HOST },
            ],
          }),
        )
      : options.neonFetchImpl(input, init);

  await assert.rejects(
    preparePreviewResources(
      { ...options, neonFetchImpl },
      deployTargets(["mainnet"]),
    ),
    /Neon branch "preview\/gh-99-pr-7" has no read-write endpoint host/,
  );
  assert.deepEqual(envs, []);
});

test("closed PRs cannot recreate previews, and unprivileged commenters cannot provision", async () => {
  for (const permission of ["write", "read"]) {
    const { options, calls, pull } = setup();
    pull.state = "closed";
    const result = await runPreviewDeployComment({
      ...options,
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      readPermission: async () => permission,
      readPullRequest: async () => pull,
      postComment: async () => {},
    });
    assert.equal(result.kind, permission === "write" ? "closed" : "denied");
    assert.deepEqual(calls, []);
  }
});

test("provision refuses an unprotected default parent before creating a branch", async () => {
  const { options, calls, branches } = setup();
  branches[0].protected = false;
  await assert.rejects(
    preparePreviewResources(options, deployTargets(["mainnet"])),
    /must be protected/,
  );
  assert.equal(branches.length, 1);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("a Neon failure does not include the project path", async () => {
  const { options } = setup();
  const neonFetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/branches") && (init?.method ?? "GET") === "GET")
      return options.neonFetchImpl(input, init);
    return Promise.resolve(Response.json({ message: "nope" }, { status: 500 }));
  };
  await assert.rejects(
    preparePreviewResources(
      { ...options, neonFetchImpl },
      deployTargets(["mainnet"]),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Neon answered 500: nope/);
      assert.doesNotMatch(error.message, /neon-mainnet|\/branches/);
      return true;
    },
  );
});

test("integration-owned preview credentials block provisioning before any Neon mutation", async () => {
  const { options, calls, envs } = setup();
  envs.push({
    key: "DATABASE_URL",
    target: ["preview"],
    configurationId: "neon-integration",
  });
  await assert.rejects(
    preparePreviewResources(options, deployTargets(["mainnet"])),
    /Disable the Neon integration/,
  );
  assert.ok(
    calls.every(
      (call) => call.method === "GET" && call.url.host === "api.vercel.com",
    ),
  );
});

test("a failed credential write never starts a Vercel deployment and does not disclose its response", async () => {
  const { options, pull, calls } = setup();
  const fetchImpl: typeof fetch = (url, init) =>
    init?.method === "POST" && String(url).includes("/env?")
      ? Promise.resolve(
          Response.json(
            { error: "postgres://private-password" },
            { status: 400 },
          ),
        )
      : options.fetchImpl(url, init);
  const comments: string[] = [];
  await assert.rejects(
    runPreviewDeployComment({
      ...options,
      fetchImpl,
      commentBody: "/deploy mainnet",
      isPullRequest: true,
      readPermission: async () => "write",
      readPullRequest: async () => pull,
      listFiles: async () => [{ filename: "packages/database/package.json" }],
      postComment: async (body: string) => {
        comments.push(body);
      },
      addReaction: async () => {},
    }),
    /Vercel POST.*failed \(400\)/,
  );
  assert.ok(!calls.some((call) => call.url.pathname === "/v13/deployments"));
  assert.doesNotMatch(comments.join("\n"), /private-password/);
});

test("close cleanup deletes only owned previews, keeps production and legacy branches, and skips reopened PRs", async () => {
  const { options, calls, branches, deployments, pull, envs } = setup();
  await preparePreviewResources(options, deployTargets(["mainnet"]));
  branches.push({
    id: "br-legacy",
    name: "preview/feat/x",
    parent_id: "br-production",
    default: false,
    protected: false,
  });
  const meta = { sokosumiPreviewRepo: "99", sokosumiPreviewPr: "7" };
  deployments.push(
    { uid: "dpl-ours", target: "preview", meta },
    { uid: "dpl-production", target: "production", meta },
    {
      uid: "dpl-other",
      target: "preview",
      meta: { ...meta, sokosumiPreviewPr: "8" },
    },
  );
  envs.push({
    id: "env-prod",
    key: "DATABASE_URL",
    target: ["production"],
    comment: "GitHub-managed preview/gh-99-pr-7",
  });
  assert.equal((await cleanupClosedPreview(options)).kind, "skip");
  assert.ok(!calls.some((call) => call.method === "DELETE"));
  pull.state = "closed";
  await cleanupClosedPreview(options);
  const removed = calls
    .filter((call) => call.method === "DELETE")
    .map((call) => call.url.pathname);
  assert.ok(removed.includes("/v13/deployments/dpl-ours"));
  assert.ok(removed.some((path) => path.endsWith("/branches/br-preview")));
  // A same-repo PR's branch is the author's, never ours to delete.
  assert.ok(!removed.some((path) => path.includes("/git/refs")));
  assert.ok(
    !removed.some((path) =>
      /dpl-production|dpl-other|env-prod|br-production|br-legacy/.test(path),
    ),
  );
  assert.deepEqual(
    branches.map((branch) => branch.id),
    ["br-production", "br-legacy"],
  );
  // Expired DBs are still found through their Vercel environment ownership marker.
  assert.deepEqual(await previewCleanupInventory(options), [7]);
});

// The two frozen Preprod Vercel projects (still named in vercel.json).
const FROZEN_PREPROD_PROJECT_IDS = [
  "prj_DsK6SqWjSU47g7O3unja5h4jtxMk",
  "prj_CSgdc8zCRyR5ZT1LH8VkDJBJTtff",
];

test("inventory, close and reconcile never call a Preprod project, and a PR known only by an old Preprod marker is not selected", async () => {
  const { options, calls, branches, pull } = setup();
  await preparePreviewResources(options, deployTargets(["mainnet"]));
  // An old Preprod Core would list PR 9; nothing may ask it.
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    return url.pathname === `/v10/projects/${FROZEN_PREPROD_PROJECT_IDS[1]}/env`
      ? Promise.resolve(
          Response.json({
            envs: [{ comment: "GitHub-managed preview/gh-99-pr-9" }],
          }),
        )
      : options.fetchImpl(input, init);
  };
  const run = { ...options, fetchImpl };
  pull.state = "closed";
  assert.deepEqual(await previewCleanupInventory(run), [7]);
  assert.equal((await cleanupClosedPreview(run)).kind, "cleanup");
  assert.deepEqual(
    branches.map((branch) => branch.id),
    ["br-production"],
  );
  const requested = calls.map((call) => String(call.url));
  for (const id of FROZEN_PREPROD_PROJECT_IDS) {
    assert.ok(!requested.some((url) => url.includes(id)), id);
  }
  assert.ok(!requested.some((url) => url.includes("neon-preprod")));
});

test("closed fork PRs are cleaned up and listed by the daily inventory", async () => {
  const { options, calls, branches, pull } = setup();
  await preparePreviewResources(
    { ...options, ref: "preview-fork/pr-7" },
    deployTargets(["mainnet"]),
  );
  pull.head.repo.id = 100;
  pull.state = "closed";
  assert.deepEqual(await previewCleanupInventory(options), [7]);
  await cleanupClosedPreview(options);
  const deleted = calls
    .filter((call) => call.method === "DELETE")
    .map((call) => call.url.pathname);
  // The git branch goes first; the env marker rediscovers the PR if it fails.
  assert.equal(
    deleted[0],
    "/repos/owner/repo/git/refs/heads/preview-fork/pr-7",
  );
  assert.ok(deleted.some((path) => path.endsWith("/br-preview")));
  assert.deepEqual(
    branches.map((branch) => branch.id),
    ["br-production"],
  );
});

test("cleanup deletes owned credentials after the git branch is renamed", async () => {
  const { options, calls, envs, pull } = setup();
  pull.state = "closed";
  pull.head.ref = "feat/new";
  envs.push(
    {
      id: "env-old",
      key: "DATABASE_URL",
      target: ["preview"],
      gitBranch: "feat/old",
      comment: "GitHub-managed preview/gh-99-pr-7",
    },
    {
      id: "env-prod",
      key: "DATABASE_URL",
      target: ["production"],
      gitBranch: "feat/old",
      comment: "GitHub-managed preview/gh-99-pr-7",
    },
  );
  await cleanupClosedPreview(options);
  const removed = calls
    .filter((call) => call.method === "DELETE")
    .map((call) => call.url.pathname);
  assert.ok(removed.some((path) => path.endsWith("/env/env-old")));
  assert.ok(!removed.some((path) => path.endsWith("/env/env-prod")));
});

test("cleanup refuses a protected branch before deleting anything", async () => {
  const { options, calls, branches, pull } = setup();
  branches.push({
    id: "br-locked",
    name: "preview/gh-99-pr-7",
    parent_id: "br-production",
    default: false,
    protected: true,
  });
  pull.state = "closed";
  await assert.rejects(cleanupClosedPreview(options), /protected\/default/);
  assert.ok(!calls.some((call) => call.method === "DELETE"));
});

test("daily inventory skips a missing PR and still includes later closed PRs", async () => {
  const { options, envs, pull, calls } = setup();
  envs.push(
    { comment: "GitHub-managed preview/gh-99-pr-6" },
    { comment: "GitHub-managed preview/gh-99-pr-7" },
  );
  const lookedUp: number[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (
      url.host !== "api.github.com" ||
      url.pathname.includes("/git/matching-refs/")
    )
      return options.fetchImpl(input, init);
    const number = Number(url.pathname.split("/").at(-1));
    lookedUp.push(number);
    return number === 6
      ? Response.json({ message: "Not Found" }, { status: 404 })
      : Response.json({ ...pull, state: "closed" });
  };
  assert.deepEqual(
    await previewCleanupInventory({ ...options, fetchImpl }),
    [7],
  );
  assert.deepEqual(lookedUp, [6, 7]);
  assert.ok(calls.every((call) => call.method === "GET"));
});

test("daily inventory still fails on GitHub authorization and service errors", async () => {
  for (const status of [401, 403, 429, 500]) {
    const { options, envs } = setup();
    envs.push({ comment: "GitHub-managed preview/gh-99-pr-7" });
    const fetchImpl: typeof fetch = async (input, init) => {
      if (new URL(String(input)).host !== "api.github.com")
        return options.fetchImpl(input, init);
      return Response.json({ message: "Request failed" }, { status });
    };
    await assert.rejects(
      previewCleanupInventory({ ...options, fetchImpl }),
      new RegExp(`GitHub ${status}`),
    );
  }
});

test("daily inventory skips open PRs and drains a backlog in bounded batches", async () => {
  const { options, envs, pull } = setup();
  for (let number = 1; number <= 261; number++) {
    envs.push({ comment: `GitHub-managed preview/gh-99-pr-${number}` });
  }
  const lookedUp: number[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (
      url.host !== "api.github.com" ||
      url.pathname.includes("/git/matching-refs/")
    )
      return options.fetchImpl(input, init);
    const number = Number(url.pathname.split("/").at(-1));
    lookedUp.push(number);
    return Promise.resolve(
      Response.json({
        ...pull,
        number,
        state: number === 1 ? "open" : "closed",
      }),
    );
  };
  const inventory = await previewCleanupInventory({ ...options, fetchImpl });
  assert.equal(inventory.length, 256);
  assert.equal(inventory[0], 2);
  assert.equal(inventory.at(-1), 257);
  assert.equal(lookedUp.at(-1), 257);
});

test("resolvePreviewPullNumber prefers PREVIEW_PR_NUMBER then the event payload", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    calls.push(String(input));
    throw new Error(`unexpected ${input}`);
  };
  assert.equal(
    await resolvePreviewPullNumber({
      event: { pull_request: { number: 4 } },
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      env: { PREVIEW_PR_NUMBER: "12" },
      fetchImpl,
    }),
    12,
  );
  assert.equal(
    await resolvePreviewPullNumber({
      event: {
        workflow_run: { pull_requests: [{ number: 9 }] },
      },
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      env: {},
      fetchImpl,
    }),
    9,
  );
  assert.deepEqual(calls, []);
});

test("resolvePreviewPullNumber looks up the workflow run then commit pulls", async () => {
  const repo = "acme/sokosumi";
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/actions/runs/99")) {
      return Response.json({ pull_requests: [] });
    }
    if (url.endsWith("/commits/abc123/pulls")) {
      return Response.json([
        {
          number: 2,
          head: { sha: "abc123", repo: { full_name: "evil/fork" } },
        },
        { number: 4, head: { sha: "def456", repo: { full_name: repo } } },
        { number: 3, head: { sha: "abc123", repo: { full_name: repo } } },
      ]);
    }
    throw new Error(`unexpected ${url}`);
  };
  assert.equal(
    await resolvePreviewPullNumber({
      event: { workflow_run: { id: 99, head_sha: "abc123" } },
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      env: {},
      fetchImpl,
    }),
    3,
  );
});

test("resolvePreviewPullNumber resolves an unmerged close from display_title bound to the head SHA", async () => {
  // Real GitHub: closed runs list no pulls, and commits/{sha}/pulls omits
  // PRs closed without merging. Only the signal run-name identifies the PR.
  const repo = "acme/sokosumi";
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/pulls/7")) {
      return Response.json({
        number: 7,
        head: { sha: "abc123", repo: { full_name: repo } },
      });
    }
    throw new Error(`unexpected ${url}`);
  };
  assert.equal(
    await resolvePreviewPullNumber({
      event: {
        workflow_run: {
          id: 99,
          head_sha: "abc123",
          display_title: "7",
          pull_requests: [],
        },
      },
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      env: { PREVIEW_PR_NUMBER: "" },
      fetchImpl,
    }),
    7,
  );
  assert.deepEqual(calls, [`https://api.github.com/repos/${repo}/pulls/7`]);
});

test("resolvePreviewPullNumber ignores a display_title PR with another head or repo", async () => {
  const repo = "acme/sokosumi";
  for (const head of [
    { sha: "def456", repo: { full_name: repo } },
    { sha: "abc123", repo: { full_name: "evil/fork" } },
  ]) {
    await assert.rejects(
      resolvePreviewPullNumber({
        event: {
          workflow_run: { id: 99, head_sha: "abc123", display_title: "7" },
        },
        githubToken: "tok",
        repoOwner: "acme",
        repoName: "sokosumi",
        env: {},
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith("/pulls/7")) return Response.json({ head });
          if (url.endsWith("/actions/runs/99")) {
            return Response.json({ pull_requests: [] });
          }
          if (url.endsWith("/commits/abc123/pulls")) return Response.json([]);
          throw new Error(`unexpected ${url}`);
        },
      }),
      /A valid PR number is required/,
    );
  }
});

test("resolvePreviewPullNumber fails when commit pulls are not a unique head SHA match", async () => {
  const repo = "acme/sokosumi";
  const options = {
    event: { workflow_run: { head_sha: "abc123" } },
    githubToken: "tok",
    repoOwner: "acme",
    repoName: "sokosumi",
    env: {},
  };
  await assert.rejects(
    resolvePreviewPullNumber({
      ...options,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/commits/abc123/pulls")) {
          return Response.json([
            { number: 4, head: { sha: "def456", repo: { full_name: repo } } },
          ]);
        }
        throw new Error(`unexpected ${url}`);
      },
    }),
    /A valid PR number is required/,
  );
  await assert.rejects(
    resolvePreviewPullNumber({
      ...options,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/commits/abc123/pulls")) {
          return Response.json([
            { number: 3, head: { sha: "abc123", repo: { full_name: repo } } },
            { number: 5, head: { sha: "abc123", repo: { full_name: repo } } },
          ]);
        }
        throw new Error(`unexpected ${url}`);
      },
    }),
    /A valid PR number is required/,
  );
});

test("resolvePreviewPullNumber fails when no PR can be resolved", async () => {
  await assert.rejects(
    resolvePreviewPullNumber({
      event: {},
      githubToken: "tok",
      repoOwner: "acme",
      repoName: "sokosumi",
      env: {},
      fetchImpl: async () => {
        throw new Error("should not fetch");
      },
    }),
    /A valid PR number is required/,
  );
});

test("Vercel errors carry Vercel's code and message, never the rest of the body", async () => {
  const fetchImpl: typeof fetch = async () =>
    Response.json(
      {
        error: { code: "bad_request", message: "Branch not found" },
        value: "postgres://secret",
      },
      { status: 400 },
    );
  await assert.rejects(
    vercelRequest(
      { fetchImpl, vercelToken: "vercel-key", teamId: "team-test" },
      "/v10/projects/prj/env",
      { method: "POST" },
    ),
    (error: Error) =>
      error.message ===
        "Vercel POST /v10/projects/prj/env failed (400): bad_request: Branch not found" &&
      !error.message.includes("secret"),
  );
});

test("inventory finds a fork preview branch whose /deploy failed before its env vars", async () => {
  const { options, calls, pull, gitRefs } = setup();
  gitRefs.push(
    { ref: "refs/heads/preview-fork/pr-7" },
    { ref: "refs/heads/preview-fork/pr-7-copy" },
  );
  pull.head.repo.id = 100;
  pull.state = "closed";
  assert.deepEqual(await previewCleanupInventory(options), [7]);
  assert.ok(
    calls.some((call) =>
      call.url.pathname.endsWith("/git/matching-refs/heads/preview-fork/pr-"),
    ),
  );
  await cleanupClosedPreview(options);
  assert.ok(
    calls.some(
      (call) =>
        call.method === "DELETE" &&
        call.url.pathname.endsWith("/git/refs/heads/preview-fork/pr-7"),
    ),
  );
});

describe("preview commands during the Network switch window", () => {
  beforeEach(() => {
    vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", undefined);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T08:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function commandRun(
    commentBody: string,
    tokenReads?: string[],
    permission = "write",
  ) {
    const fixture = setup();
    const posted: string[] = [];
    if (commentBody !== "/deploy") {
      fixture.branches.push({
        id: "br-preview",
        name: "preview/gh-99-pr-7",
        parent_id: "br-production",
        default: false,
        protected: false,
      });
    }
    const options = {
      ...fixture.options,
      commentBody,
      isPullRequest: true,
      issueNumber: 7,
      readPermission: async () => permission,
      readPullRequest: async () => fixture.pull,
      listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
      postComment: async (body: string) => {
        posted.push(body);
      },
      addReaction: async () => {},
    };
    if (tokenReads) {
      Object.defineProperty(options.neonEnv, "NEON_API_KEY", {
        get() {
          tokenReads.push("neon");
          throw new Error("Neon key read");
        },
      });
    }
    return {
      ...fixture,
      posted,
      run: () =>
        commentBody === "/deploy"
          ? runPreviewDeployComment(options)
          : runResetDbJobComment(options),
    };
  }

  function recordedCalls(calls: ReturnType<typeof setup>["calls"]) {
    return JSON.stringify(
      calls
        .filter(({ url }) => url.host !== "api.github.com")
        .map(({ url, method, body }) => [method, String(url), body]),
    );
  }

  for (const command of ["/deploy", "/reset-db", "/deploy --reset-db"]) {
    test(`${command} makes the same calls with an unset or empty variable`, async () => {
      const unset = commandRun(command);
      await unset.run();
      vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", "");
      const empty = commandRun(command);
      await empty.run();
      assert.deepEqual(recordedCalls(empty.calls), recordedCalls(unset.calls));
      for (const fixture of [unset, empty]) {
        assert.ok(
          fixture.calls.some(({ url }) => url.host === "console.neon.tech"),
        );
        assert.ok(
          fixture.calls.some(({ url }) => url.host === "api.vercel.com"),
        );
      }
    });

    test(`${command} denies an unauthorized commenter before the pause notice`, async () => {
      vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", "2026-12-09T11:42Z");
      const fixture = commandRun(command, undefined, "read");
      assert.equal((await fixture.run()).kind, "denied");
      assert.deepEqual(fixture.posted, [
        `Only people with write access to this repository can ${command === "/deploy" ? "trigger preview deployments" : "reset preview databases"}.`,
      ]);
      assert.deepEqual(fixture.calls, []);
    });

    for (const [value, until] of [
      ["2026-12-09T11:42Z", "until about 11:42 UTC"],
      ["2000-01-01T00:00Z", "until about 00:00 UTC"],
      ["not-a-time <private>", "until the switch is finished"],
      ["2026-12-09T11:42:00Z", "until the switch is finished"],
      [" ", "until the switch is finished"],
    ]) {
      test(`${command} with ${JSON.stringify(value)} replies without reading the Neon key or calling Neon or Vercel`, async () => {
        vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", value);
        const tokenReads: string[] = [];
        const fixture = commandRun(command, tokenReads);
        assert.equal((await fixture.run()).kind, "paused");
        assert.deepEqual(fixture.posted, [
          `Previews are paused while the Sokosumi Network switch is in progress, ${until}. Nothing was created or changed for this pull request. Comment \`/deploy\` again after that time.`,
        ]);
        assert.deepEqual(fixture.calls, []);
        assert.deepEqual(tokenReads, []);
      });
    }
  }

  for (const action of ["closed", "renew", "cleanup"]) {
    test(`${action} makes the same calls with the variable set or unset`, async () => {
      const recordings: ReturnType<typeof setup>["calls"][] = [];
      for (const value of [undefined, "2026-12-09T11:42Z"]) {
        vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", value);
        const fixture = setup();
        await preparePreviewResources(
          fixture.options,
          deployTargets(["mainnet"], ["core"]),
        );
        fixture.calls.length = 0;
        if (action === "renew") await renewOpenPreview(fixture.options);
        else {
          fixture.pull.state = "closed";
          if (action === "closed") await cleanupClosedPreview(fixture.options);
          else await previewCleanupInventory(fixture.options);
        }
        recordings.push(fixture.calls);
      }
      const [unsetCalls, setCalls] = recordings;
      assert.deepEqual(recordedCalls(setCalls), recordedCalls(unsetCalls));
      for (const calls of recordings) assert.ok(calls.length > 0);
    });
  }
});
