import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { format } from "node:util";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { admitDestination } from "../../packages/database/scripts/network-rehearsal/destination.ts";
import { CLEAR_STRIPE_IDS_SQL } from "../agent-db/clear-stripe-ids.mjs";
import {
  branchPlaced,
  previewParentDigest,
  readWriteEndpointHost,
} from "../agent-db/neon-api.mjs";
import { runResetDbJobComment } from "./preview-db-reset.mjs";

import {
  cleanupClosedPreview,
  previewCleanupInventory,
  renewOpenPreview,
  resolvePreviewPullNumber,
} from "./preview-lifecycle.ts";
import {
  cleanupPreviewResources,
  PLACED_PREVIEW_CORE_FAILURE_HINT,
  preparePreviewResources,
  previewNeonConfigs,
  vercelRequest,
} from "./preview-resources.ts";
import { deployTargets, runPreviewDeployComment } from "./vercel-deploy.mjs";

interface Branch {
  id: string;
  name: string;
  default: boolean;
  protected: boolean;
  parent_id?: string;
  expires_at?: string;
}

const PARENT_HOST = "ep-parent.c-5.us-east-2.aws.neon.tech";
const PREVIEW_HOST = "ep-preview.c-5.us-east-2.aws.neon.tech";
const PREVIEW_POOLED_URL = `postgresql://role:secret@ep-preview-pooler.c-5.us-east-2.aws.neon.tech/db`;
const PREVIEW_DIRECT_URL = `postgresql://role:secret@${PREVIEW_HOST}/db`;

/** `ep-preview` for the first preview branch, `ep-preview-new` for a reset's copy. */
function previewHost(branchId: string) {
  return { "br-preview": "ep-preview", "br-preview-new": "ep-preview-new" }[
    branchId
  ];
}

function setup({
  placed = false,
  clearStatus = 200,
  parentHost = PARENT_HOST,
  sqlHandler,
  parentEndpointHandler,
  envPostHandler,
}: {
  placed?: boolean;
  clearStatus?: number;
  parentHost?: string;
  sqlHandler?: (url: URL, init: RequestInit) => Promise<Response> | Response;
  parentEndpointHandler?: (
    url: URL,
    init: RequestInit,
  ) => Promise<Response> | Response;
  envPostHandler?: (
    body: Record<string, string>,
    url: URL,
    init: RequestInit,
  ) => Promise<Response> | Response | undefined;
} = {}) {
  const calls: {
    url: URL;
    method: string;
    body: Record<string, string>;
    headers: Record<string, string>;
    redirect?: RequestRedirect;
    signal?: AbortSignal | null;
  }[] = [];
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
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    calls.push({
      url,
      method,
      body,
      headers,
      redirect: init.redirect,
      signal: init.signal,
    });
    const json = (value: unknown) => Response.json(value);
    // A reset's new copy (`br-preview-new`) gets its own host.
    if (url.host.startsWith("ep-preview") && url.pathname === "/sql") {
      if (body.query === CLEAR_STRIPE_IDS_SQL)
        return Response.json(
          { rows: [{ users: 0, organizations: 0, subscriptions: 0 }] },
          { status: clearStatus },
        );
      if (sqlHandler) return sqlHandler(url, init);
      return json({ rows: [{ placed }] });
    }
    if (url.host === "api.github.com")
      return json(
        url.pathname.includes("/git/matching-refs/") ? gitRefs : pull,
      );
    if (url.host === "console.neon.tech") {
      if (url.pathname.endsWith("/branches")) {
        if (method === "POST") {
          const branch = {
            id: branches.some(({ id }) => id === "br-preview")
              ? "br-preview-new"
              : "br-preview",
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
        const id = url.searchParams.get("branch_id") ?? "";
        assert.ok(previewHost(id), id);
        const uri =
          url.searchParams.get("pooled") === "true"
            ? PREVIEW_POOLED_URL
            : PREVIEW_DIRECT_URL;
        return json({ uri: uri.replace("ep-preview", previewHost(id)) });
      }
      const ownEndpoints = url.pathname.match(
        /\/branches\/(br-preview[^/]*)\/endpoints$/,
      );
      if (ownEndpoints) {
        return json({
          endpoints: [
            {
              branch_id: ownEndpoints[1],
              type: "read_write",
              host: `${previewHost(ownEndpoints[1])}${PREVIEW_HOST.slice("ep-preview".length)}`,
            },
          ],
        });
      }
      if (url.pathname.endsWith("/branches/br-production/endpoints")) {
        if (parentEndpointHandler) return parentEndpointHandler(url, init);
        return json({
          endpoints: [
            {
              branch_id: "br-production",
              type: "read_write",
              host: parentHost,
            },
          ],
        });
      }
      // The Stripe id clear asks which branch owns the preview host.
      if (/\/projects\/[^/]+\/endpoints$/.test(url.pathname)) {
        return json({
          endpoints: branches
            .filter(({ id }) => previewHost(id))
            .map(({ id }) => ({
              branch_id: id,
              type: "read_write",
              host: `${previewHost(id)}${PREVIEW_HOST.slice("ep-preview".length)}`,
            })),
        });
      }
      const index = branches.findIndex((branch) =>
        url.pathname.endsWith(`/${branch.id}`),
      );
      assert.notEqual(index, -1, url.pathname);
      if (method === "DELETE") branches.splice(index, 1);
      else if (method === "PATCH") {
        assert.deepEqual(Object.keys(body), ["branch"]);
        assert.ok(
          typeof body.branch.expires_at === "string" ||
            typeof body.branch.name === "string",
        );
        Object.assign(branches[index], body.branch);
      } else if (method === "GET") return json({ branch: branches[index] });
      else assert.fail(`Unexpected Neon call ${method} ${url.pathname}`);
      return json({});
    }
    if (url.pathname.endsWith("/env")) {
      if (method === "GET") return json({ envs });
      assert.equal(url.searchParams.get("upsert"), "true");
      if (envPostHandler) {
        const overridden = envPostHandler(body, url, init);
        if (overridden) return overridden;
      }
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

describe("Stripe ids on preview copies", () => {
  const isClear = (call: { url: URL; body: Record<string, string> }) =>
    call.url.pathname === "/sql" && call.body.query === CLEAR_STRIPE_IDS_SQL;
  const isEnvWrite = (call: { url: URL; method: string }) =>
    call.method === "POST" && call.url.pathname.endsWith("/env");

  test("a new copy is created pending, cleared and renamed before any Vercel write", async () => {
    const { options, calls, branches } = setup();
    await preparePreviewResources(options, deployTargets(["mainnet"]));
    const create = calls.find(
      (call) =>
        call.method === "POST" && call.url.pathname.endsWith("/branches"),
    );
    assert.equal(
      (create?.body.branch as unknown as { name: string }).name,
      "preview/gh-99-pr-7-stripe-pending",
    );
    const clear = calls.findIndex(isClear);
    const rename = calls.findIndex(
      (call) =>
        call.method === "PATCH" &&
        (call.body.branch as unknown as { name?: string }).name ===
          "preview/gh-99-pr-7",
    );
    assert.ok(clear > 0 && rename > clear);
    assert.ok(rename < calls.findIndex(isEnvWrite));
    assert.equal(branches[1].name, "preview/gh-99-pr-7");
  });

  test("a redeploy of a cleared copy does not clear again", async () => {
    const { options, calls, branches } = setup();
    branches.push({
      id: "br-preview",
      name: "preview/gh-99-pr-7",
      parent_id: "br-production",
      default: false,
      protected: false,
    });
    await preparePreviewResources(options, deployTargets(["mainnet"]));
    assert.ok(!calls.some(isClear));
  });

  test("a pending copy left by an earlier run is cleared instead of reused as is", async () => {
    const { options, calls, branches } = setup();
    branches.push({
      id: "br-preview",
      name: "preview/gh-99-pr-7-stripe-pending",
      parent_id: "br-production",
      default: false,
      protected: false,
    });
    await preparePreviewResources(options, deployTargets(["mainnet"]));
    assert.equal(calls.filter(isClear).length, 1);
    assert.ok(
      !calls.some(
        (call) =>
          call.method === "POST" && call.url.pathname.endsWith("/branches"),
      ),
    );
    assert.equal(branches[1].name, "preview/gh-99-pr-7");
  });

  test("closing the PR deletes a pending copy too", async () => {
    const { options, branches } = setup();
    branches.push({
      id: "br-preview",
      name: "preview/gh-99-pr-7-stripe-pending",
      parent_id: "br-production",
      default: false,
      protected: false,
    });
    const result = await cleanupPreviewResources(
      options,
      deployTargets(["mainnet"]),
    );
    assert.equal(result.branches, 1);
    assert.deepEqual(
      branches.map((branch) => branch.name),
      ["main"],
    );
  });

  test("a failed clear keeps the pending name and writes no Vercel variable", async () => {
    const { options, calls, branches, envs } = setup({ clearStatus: 500 });
    await assert.rejects(
      preparePreviewResources(options, deployTargets(["mainnet"])),
      /Clearing Stripe ids failed \(HTTP 500\)/,
    );
    assert.equal(branches[1].name, "preview/gh-99-pr-7-stripe-pending");
    assert.deepEqual(envs, []);
    assert.ok(!calls.some(isEnvWrite));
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
        `${key} does not match the read-write endpoint of Neon branch "preview/gh-99-pr-7-stripe-pending"`,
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
    /Neon branch "preview\/gh-99-pr-7-stripe-pending" has no read-write endpoint host/,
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

test("inventory finds a closed PR known only by its pending copy", async () => {
  // A /deploy whose Stripe id clear failed leaves only the pending copy.
  const { options, pull, branches } = setup();
  branches.push({
    id: "br-preview",
    name: "preview/gh-99-pr-7-stripe-pending",
    parent_id: "br-production",
    default: false,
    protected: false,
  });
  pull.state = "closed";
  assert.deepEqual(await previewCleanupInventory(options), [7]);
  await cleanupClosedPreview(options);
  assert.deepEqual(
    branches.map(({ name }) => name),
    ["main"],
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

describe("placed preview copies", () => {
  const PLACED_KEYS = [
    "DATABASE_SCHEMA_SHARED",
    "DATABASE_SCHEMA_MAINNET",
    "DATABASE_SCHEMA_PREPROD",
    "NETWORK_PREPROD_ENABLED",
    "NETWORK_PREVIEW_PARENT_DIGEST",
  ];
  const PINNED_PARENT_DIGEST =
    "beee51f18f5b9efd1e6b52f29c30735d7e7ff84a3d3aa4abcff0863e27012fb4";
  const OWNER_COMMENT = "GitHub-managed preview/gh-99-pr-7";
  const FORK_SHA = "a".repeat(40);

  beforeEach(() => {
    vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", undefined);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T08:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function deployRun(
    commentBody: string,
    config: Parameters<typeof setup>[0] & {
      fork?: boolean;
      failedApp?: string;
    } = {},
  ) {
    const fixture = setup(config);
    const posted: string[] = [];
    if (
      commentBody !== "/deploy" &&
      !commentBody.startsWith(`/deploy ${FORK_SHA}`)
    ) {
      fixture.branches.push({
        id: "br-preview",
        name: "preview/gh-99-pr-7",
        parent_id: "br-production",
        default: false,
        protected: false,
      });
    }
    if (config.fork) {
      fixture.pull.head = {
        ref: "fork-branch",
        sha: FORK_SHA,
        repo: { id: 100 },
      };
    }
    const baseFetch = fixture.options.fetchImpl;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (
        config.failedApp &&
        url.pathname === "/v13/deployments" &&
        (init?.method ?? "GET") === "POST"
      ) {
        const res = await baseFetch(input, init);
        const deployment = await res.json();
        const isFailed =
          (config.failedApp === "core" &&
            deployment.name === "sokosumi-core-mainnet") ||
          (config.failedApp === "web" &&
            deployment.name === "sokosumi-app-mainnet");
        return Response.json({
          ...deployment,
          readyState: isFailed ? "ERROR" : "READY",
        });
      }
      return baseFetch(input, init);
    };
    const options = {
      ...fixture.options,
      fetchImpl,
      commentBody,
      isPullRequest: true,
      issueNumber: 7,
      readPermission: async () => "write",
      readPullRequest: async () => fixture.pull,
      listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
      pointBranch: async () => {},
      upsertPreviewComment: async () => {},
      postComment: async (body: string) => {
        posted.push(body);
      },
      addReaction: async () => {},
    };
    return {
      ...fixture,
      posted,
      run: () =>
        commentBody.startsWith("/reset-db") ||
        commentBody.includes("--reset-db")
          ? runResetDbJobComment(options)
          : runPreviewDeployComment(options),
    };
  }

  function recordWire(calls: ReturnType<typeof setup>["calls"]) {
    return calls
      .filter(({ url }) => url.host !== "api.github.com")
      .map(({ url, method, body }) => [method, String(url), body]);
  }

  function captureConsole() {
    const output: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => {
        output.push(format(...args));
      }),
    );
    return {
      output,
      restore() {
        for (const spy of spies) spy.mockRestore();
      },
    };
  }

  for (const command of ["/deploy", "/reset-db", "/deploy --reset-db"]) {
    test(`unplaced: every request the placement step adds is the read and none is a write (${command})`, async () => {
      const unplaced = deployRun(command, { placed: false });
      await unplaced.run();

      const firstWriteIndex = unplaced.calls.findIndex(
        ({ url, method }) => method === "POST" && url.pathname.endsWith("/env"),
      );
      // A new copy clears its Stripe ids and renames itself first.
      const endpointIndex = unplaced.calls.findLastIndex(
        ({ url, method, body }, index) =>
          index < firstWriteIndex &&
          ((method === "GET" &&
            url.pathname.endsWith("/branches/br-preview/endpoints")) ||
            (method === "PATCH" && typeof body.branch?.name === "string")),
      );
      assert.ok(endpointIndex >= 0 && firstWriteIndex > endpointIndex);

      const placementStepCalls = unplaced.calls.slice(
        endpointIndex + 1,
        firstWriteIndex,
      );
      assert.ok(placementStepCalls.length > 0);
      for (const read of placementStepCalls) {
        assert.equal(read.url.href, `https://${PREVIEW_HOST}/sql`);
        assert.equal(read.method, "POST");
        assert.equal(read.redirect, "error");
        assert.ok(read.signal instanceof AbortSignal);
        assert.deepEqual(read.headers, {
          "content-type": "application/json",
          "neon-array-mode": "false",
          "neon-connection-string": PREVIEW_DIRECT_URL,
          "neon-raw-text-output": "false",
        });
        assert.deepEqual(read.body.params, [
          "public",
          "sokosumi_network_placement",
        ]);
        assert.match(
          String(read.body.query),
          /pg_catalog\.pg_class.*pg_catalog\.pg_namespace/s,
        );
      }

      for (const key of PLACED_KEYS) {
        assert.equal(
          unplaced.envs.some((env) => env.key === key),
          false,
          key,
        );
      }
      // A reset checks and saves in a pass before its swap, and saves the
      // new copy's URLs in a second pass after it.
      const swap = unplaced.calls.findIndex(
        ({ method }) => method === "DELETE",
      );
      const firstPass =
        swap < 0 ? unplaced.calls : unplaced.calls.slice(0, swap);
      const envGetPaths = firstPass
        .filter(
          ({ url, method }) =>
            method === "GET" && url.pathname.endsWith("/env"),
        )
        .map(({ url }) => url.pathname);
      assert.equal(envGetPaths.length, new Set(envGetPaths).size);
      // The only DELETE is a reset removing the branch it replaced.
      assert.deepEqual(
        unplaced.calls
          .filter(({ method }) => method === "DELETE")
          .map(({ url }) => url.pathname.split("/").at(-1)),
        command.includes("reset") ? ["br-preview"] : [],
      );
      assert.ok(
        !unplaced.calls.some(({ url }) =>
          url.pathname.endsWith("/branches/br-production/endpoints"),
        ),
      );
    });

    test(`placed ${command} differs from unplaced only by the five-name ownership check, parent endpoint lookup, and five schema writes`, async () => {
      const unplaced = deployRun(command, { placed: false });
      await unplaced.run();
      const placed = deployRun(command, { placed: true });
      await placed.run();

      // The ownership check is the env read between a placement read and
      // the next env write; a reset makes one per pass.
      let afterPlacementRead = false;
      const ownershipChecks = new Set(
        placed.calls.flatMap((call, index) => {
          if (
            call.url.pathname === "/sql" &&
            call.body.query !== CLEAR_STRIPE_IDS_SQL
          )
            afterPlacementRead = true;
          if (call.method === "POST" && call.url.pathname.endsWith("/env"))
            afterPlacementRead = false;
          return afterPlacementRead &&
            call.method === "GET" &&
            call.url.pathname.endsWith("/env")
            ? [index]
            : [];
        }),
      );
      assert.ok(ownershipChecks.size > 0);
      const placedWithoutExtras = placed.calls.filter(
        ({ url, method, body }, index) =>
          !ownershipChecks.has(index) &&
          !url.pathname.endsWith("/branches/br-production/endpoints") &&
          !(
            method === "POST" &&
            url.pathname.endsWith("/env") &&
            PLACED_KEYS.includes(body.key)
          ),
      );
      assert.deepEqual(
        recordWire(placedWithoutExtras),
        recordWire(unplaced.calls),
      );
    });
  }

  test("unplaced provisioning with old owned copies of the five names makes no DELETE", async () => {
    const run = deployRun("/deploy", { placed: false });
    run.envs.push(
      ...PLACED_KEYS.map((key) => ({
        id: `owned-old-${key}`,
        key,
        target: ["preview"],
        gitBranch: "feat/old",
        comment: OWNER_COMMENT,
      })),
      ...PLACED_KEYS.map((key) => ({
        id: `owned-current-${key}`,
        key,
        target: ["preview"],
        gitBranch: "feat/x",
        comment: OWNER_COMMENT,
      })),
    );
    await run.run();
    assert.ok(!run.calls.some((call) => call.method === "DELETE"));
    assert.ok(
      !run.calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.pathname.endsWith("/env") &&
          PLACED_KEYS.includes(call.body.key),
      ),
    );
    assert.ok(run.deployments.length > 0);
  });

  test("unplaced provisioning with a manually owned schema name deploys without refusing", async () => {
    const run = deployRun("/deploy", { placed: false });
    run.envs.push(
      {
        id: "manual-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        gitBranch: "feat/x",
        comment: "manual",
      },
      {
        id: "integration-preprod",
        key: "NETWORK_PREPROD_ENABLED",
        target: ["preview"],
        gitBranch: "feat/x",
        configurationId: "neon-integration",
        comment: OWNER_COMMENT,
      },
    );
    await run.run();
    assert.ok(!run.calls.some((call) => call.method === "DELETE"));
    assert.ok(
      !run.calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.pathname.endsWith("/env") &&
          PLACED_KEYS.includes(call.body.key),
      ),
    );
    assert.ok(run.deployments.length > 0);
  });

  for (const [label, commandBody, fork, expectedRef] of [
    ["same-repo PR", "/deploy", false, "feat/x"],
    ["fork PR", `/deploy ${FORK_SHA}`, true, "preview-fork/pr-7"],
  ] as const) {
    test(`placed ${label} writes the five names to the Core project scoped to the git branch with the owner comment before deployment`, async () => {
      const run = deployRun(commandBody, { placed: true, fork });
      await run.run();

      const [coreTarget] = deployTargets(["mainnet"], ["core"]);
      const expectedEnvPath = `/v10/projects/${coreTarget.projectId}/env`;
      const expectedValues: Record<string, string> = {
        DATABASE_SCHEMA_SHARED: "shared",
        DATABASE_SCHEMA_MAINNET: "mainnet",
        DATABASE_SCHEMA_PREPROD: "preprod",
        NETWORK_PREPROD_ENABLED: "false",
        NETWORK_PREVIEW_PARENT_DIGEST: PINNED_PARENT_DIGEST,
      };
      const firstDeploy = run.calls.findIndex(
        ({ url, method }) =>
          url.pathname === "/v13/deployments" && method === "POST",
      );
      assert.ok(firstDeploy > 0);

      for (const [key, value] of Object.entries(expectedValues)) {
        const writeIndex = run.calls.findIndex(
          ({ url, method, body }) =>
            method === "POST" &&
            url.pathname.endsWith("/env") &&
            body.key === key,
        );
        assert.ok(
          writeIndex >= 0 && writeIndex < firstDeploy,
          `${key} must be written before deployment`,
        );
        assert.equal(run.calls[writeIndex].url.host, "api.vercel.com");
        assert.equal(run.calls[writeIndex].url.pathname, expectedEnvPath);
        assert.equal(
          run.calls[writeIndex].url.searchParams.get("upsert"),
          "true",
        );
        assert.deepEqual(run.calls[writeIndex].body, {
          key,
          value,
          type: "encrypted",
          target: ["preview"],
          gitBranch: expectedRef,
          comment: OWNER_COMMENT,
        });
      }
    });
  }

  for (const [label, entry] of [
    ...PLACED_KEYS.map(
      (key) =>
        [
          `another owner on ${key}`,
          {
            id: `foreign-${key}`,
            key,
            target: ["preview"],
            gitBranch: "feat/x",
            comment: "manual",
          },
        ] as const,
    ),
    [
      "an integration entry carrying our owner comment",
      {
        id: "integration-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        gitBranch: "feat/x",
        comment: OWNER_COMMENT,
        configurationId: "neon-integration",
      },
    ],
    [
      "a multi-target entry carrying our owner comment",
      {
        id: "multi-target-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview", "production"],
        gitBranch: "feat/x",
        comment: OWNER_COMMENT,
      },
    ],
    [
      "an all-preview entry owned by another workflow",
      {
        id: "all-preview-mainnet",
        key: "DATABASE_SCHEMA_MAINNET",
        target: ["preview"],
        comment: "manual",
      },
    ],
  ] as const) {
    test(`refuses placed provisioning before any write for ${label}`, async () => {
      const run = deployRun("/deploy", { placed: true });
      run.envs.push({ ...entry });
      await assert.rejects(run.run(), /owned by another workflow/);
      assert.ok(
        !run.calls.some(
          (call) =>
            call.method === "POST" && call.url.pathname.endsWith("/env"),
        ),
      );
      assert.ok(!run.calls.some((call) => call.method === "DELETE"));
      assert.deepEqual(run.deployments, []);
    });
  }

  test("allows placed provisioning when schema variables belong to production, another branch, or this workflow", async () => {
    const run = deployRun("/deploy", { placed: true });
    run.envs.push(
      {
        id: "prod-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["production"],
        comment: "manual",
      },
      {
        id: "other-branch-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        gitBranch: "feat/other",
        comment: "GitHub-managed preview/gh-99-pr-8",
      },
      {
        id: "ours-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        gitBranch: "feat/x",
        comment: OWNER_COMMENT,
      },
    );
    await run.run();
    assert.ok(run.deployments.length > 0);
  });

  test("a redirect answer to the placement read fails without following, writing, or deploying", async () => {
    let sawRead = false;
    let followed = false;
    const run = deployRun("/deploy", {
      sqlHandler: (_url, init) => {
        if (sawRead) followed = true;
        sawRead = true;
        if (init.redirect === "error") {
          return Promise.reject(new TypeError("redirect refused"));
        }
        return Response.json({ rows: [{ placed: true }] });
      },
    });
    await assert.rejects(run.run(), /Placement read failed/);
    assert.equal(sawRead, true);
    assert.equal(followed, false);
    assert.deepEqual(run.envs, []);
    assert.deepEqual(run.deployments, []);
    assert.equal(run.posted.length, 1);
    assert.match(run.posted[0], /Preview deploy failed: Placement read failed/);
  });

  test("the placement read sets a 30-second timeout on direct and job paths, refuses redirects, sends only the four headers, and fails closed on timeout", async () => {
    const expectedHeaders = {
      "content-type": "application/json",
      "neon-array-mode": "false",
      "neon-connection-string": PREVIEW_DIRECT_URL,
      "neon-raw-text-output": "false",
    };
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      let directInit: RequestInit | undefined;
      const directPlaced = await branchPlaced(PREVIEW_DIRECT_URL, {
        fetchImpl: async (_input, init) => {
          directInit = init;
          return Response.json({ rows: [{ placed: true }] });
        },
      });
      assert.equal(directPlaced, true);
      assert.ok(directInit?.signal instanceof AbortSignal);
      const directSignalIndex = timeoutSpy.mock.results.findIndex(
        (result) =>
          result.type === "return" && result.value === directInit?.signal,
      );
      assert.ok(directSignalIndex >= 0);
      assert.equal(timeoutSpy.mock.calls[directSignalIndex][0], 30_000);
      assert.equal(directInit?.redirect, "error");
      assert.deepEqual(
        Object.fromEntries(new Headers(directInit?.headers).entries()),
        expectedHeaders,
      );

      timeoutSpy.mockClear();
      let jobInit: RequestInit | undefined;
      const [{ config }] = previewNeonConfigs(
        {
          neonEnv: {
            NEON_API_KEY: "neon-key",
            NEON_PREVIEW_PROJECT_ID_MAINNET: "neon-mainnet",
          },
          neonFetchImpl: async (_input, init) => {
            jobInit = init;
            return Response.json({ rows: [{ placed: true }] });
          },
        },
        ["mainnet"],
      );
      const jobPlaced = await branchPlaced(PREVIEW_DIRECT_URL, config);
      assert.equal(jobPlaced, true);
      assert.ok(jobInit?.signal instanceof AbortSignal);
      const jobSignalIndex = timeoutSpy.mock.results.findIndex(
        (result) =>
          result.type === "return" && result.value === jobInit?.signal,
      );
      assert.ok(jobSignalIndex >= 0);
      assert.equal(timeoutSpy.mock.calls[jobSignalIndex][0], 30_000);
      assert.equal(jobInit?.redirect, "error");
      assert.deepEqual(
        Object.fromEntries(new Headers(jobInit?.headers).entries()),
        expectedHeaders,
      );
    } finally {
      timeoutSpy.mockRestore();
    }

    const timedOut = deployRun("/deploy", {
      sqlHandler: (_url, init) => {
        assert.ok(init.signal instanceof AbortSignal);
        return Promise.reject(
          Object.assign(new Error("timed out"), { name: "TimeoutError" }),
        );
      },
    });
    await assert.rejects(timedOut.run(), /Placement read failed/);
    assert.deepEqual(timedOut.envs, []);
    assert.deepEqual(timedOut.deployments, []);
  });

  test("refuses a placed branch whose parent reports the same endpoint host", async () => {
    const run = deployRun("/deploy", {
      placed: true,
      parentHost: PREVIEW_HOST,
    });
    await assert.rejects(run.run(), /shares its parent endpoint/);
    assert.deepEqual(run.envs, []);
    assert.deepEqual(run.deployments, []);
  });

  for (const [label, sqlHandler] of [
    [
      "network error",
      () =>
        Promise.reject(
          new Error(`connect ${PREVIEW_DIRECT_URL} ${PARENT_HOST}`),
        ),
    ],
    [
      "HTTP 201",
      () => Response.json({ rows: [{ placed: false }] }, { status: 201 }),
    ],
    ["HTTP 204", () => new Response(null, { status: 204 })],
    [
      "HTTP 400",
      () => Response.json({ message: PREVIEW_DIRECT_URL }, { status: 400 }),
    ],
    [
      "HTTP 401",
      () => Response.json({ message: "unauthorized" }, { status: 401 }),
    ],
    [
      "HTTP 500",
      () => Response.json({ message: PREVIEW_DIRECT_URL }, { status: 500 }),
    ],
    ["invalid JSON", () => new Response("not-json", { status: 200 })],
    ["null JSON body", () => Response.json(null)],
    ["missing rows", () => Response.json({})],
    ["no row", () => Response.json({ rows: [] })],
    [
      "two rows",
      () => Response.json({ rows: [{ placed: false }, { placed: false }] }),
    ],
    ["null row", () => Response.json({ rows: [null] })],
    ["empty row", () => Response.json({ rows: [{}] })],
    ["string false", () => Response.json({ rows: [{ placed: "false" }] })],
    ["string true", () => Response.json({ rows: [{ placed: "true" }] })],
    ["number zero", () => Response.json({ rows: [{ placed: 0 }] })],
    ["null placed", () => Response.json({ rows: [{ placed: null }] })],
    ["array row", () => Response.json({ rows: [[false]] })],
  ] as [string, NonNullable<Parameters<typeof setup>[0]>["sqlHandler"]][]) {
    test(`a failed or malformed placement read (${label}) creates no deployment and writes no variables`, async () => {
      const run = deployRun("/deploy", { sqlHandler });
      await assert.rejects(run.run(), /Placement read/);
      assert.deepEqual(run.envs, []);
      assert.deepEqual(run.deployments, []);
      assert.equal(run.posted.length, 1);
      assert.match(run.posted[0], /Preview deploy failed: Placement read/);
    });
  }

  test("branchPlaced rejects pooled or non-Neon URLs without calling fetch", async () => {
    const called: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      called.push(String(input));
      throw new Error("should not fetch");
    };
    for (const badUrl of [
      PREVIEW_POOLED_URL,
      "postgresql://role:secret@localhost:5432/db",
      "not-a-url",
    ]) {
      await assert.rejects(
        branchPlaced(badUrl, { fetchImpl }),
        /direct Neon database URL/,
      );
    }
    assert.deepEqual(called, []);
  });

  test("previewParentDigest matches destination.ts for the same host and rejects empty or pooled hosts", () => {
    const upperHost = PARENT_HOST.toUpperCase();
    const expected = admitDestination("deploy", "shared", {
      DATABASE_SCHEMA_SHARED: "shared",
      DATABASE_SCHEMA_MAINNET: "mainnet",
      DATABASE_SCHEMA_PREPROD: "preprod",
      DATABASE_URL_UNPOOLED: `postgresql://role:secret@${upperHost}/db`,
    }).endpointDigest;
    assert.equal(expected, PINNED_PARENT_DIGEST);
    assert.equal(previewParentDigest(PARENT_HOST), PINNED_PARENT_DIGEST);
    assert.equal(previewParentDigest(upperHost), PINNED_PARENT_DIGEST);

    for (const bad of [
      "",
      "ep-parent-pooler.c-5.us-east-2.aws.neon.tech",
      "pgbouncer.example.com",
    ]) {
      assert.throws(
        () => previewParentDigest(bad),
        (error: unknown) =>
          error instanceof Error &&
          error.message === "Invalid preview parent endpoint" &&
          (!bad || !error.message.includes(bad)),
      );
    }
  });

  for (const command of ["/deploy", "/reset-db"]) {
    test(`parent endpoint lookup failure uses a fixed value-free message in job output, thrown errors, and PR replies (${command})`, async () => {
      const sensitive = [
        PARENT_HOST,
        PREVIEW_HOST,
        PREVIEW_DIRECT_URL,
        PINNED_PARENT_DIGEST,
        "secret",
        "upstream-parent-detail",
      ];
      for (const parentEndpointHandler of [
        () =>
          Response.json(
            {
              message: `upstream-parent-detail ${PARENT_HOST} ${PREVIEW_DIRECT_URL} ${PINNED_PARENT_DIGEST}`,
            },
            { status: 500 },
          ),
        () =>
          Promise.reject(
            new Error(`upstream-parent-detail ${PARENT_HOST} ${PREVIEW_HOST}`),
          ),
        () => Response.json({ endpoints: [] }),
      ]) {
        const consoleCapture = captureConsole();
        let run: ReturnType<typeof deployRun>;
        let thrown: unknown;
        try {
          run = deployRun(command, { placed: true, parentEndpointHandler });
          try {
            await run.run();
          } catch (error) {
            thrown = error;
          }
        } finally {
          consoleCapture.restore();
        }
        assert.ok(thrown instanceof Error);
        assert.match(thrown.message, /Preview parent endpoint lookup failed/);
        assert.equal(run.posted.length, 1);
        assert.match(run.posted[0], /Preview parent endpoint lookup failed/);
        const combined = [
          thrown.message,
          ...run.posted,
          ...consoleCapture.output,
        ].join("\n");
        for (const token of sensitive) {
          assert.ok(!combined.includes(token), `output leaked ${token}`);
        }
        assert.deepEqual(run.envs, []);
        assert.deepEqual(run.deployments, []);
      }
    });

    test(`failed writes of the five schema variables use a fixed value-free message in job output, thrown errors, and PR replies (${command})`, async () => {
      const sensitive = [
        PINNED_PARENT_DIGEST,
        PARENT_HOST,
        PREVIEW_HOST,
        PREVIEW_DIRECT_URL,
        "secret",
        "UPSTREAM_ECHO",
      ];
      const cases: [
        string,
        (
          body: Record<string, string>,
        ) => Promise<Response> | Response | undefined,
      ][] = [
        ...PLACED_KEYS.map(
          (
            key,
          ): [
            string,
            (
              body: Record<string, string>,
            ) => Promise<Response> | Response | undefined,
          ] => [
            `${key} (HTTP 400)`,
            (body) =>
              body.key === key
                ? Response.json(
                    {
                      error: {
                        code: "UPSTREAM_ECHO",
                        message: `bad value ${body.value} ${PARENT_HOST} ${PREVIEW_DIRECT_URL}`,
                      },
                    },
                    { status: 400 },
                  )
                : undefined,
          ],
        ),
        ...PLACED_KEYS.map(
          (
            key,
          ): [
            string,
            (
              body: Record<string, string>,
            ) => Promise<Response> | Response | undefined,
          ] => [
            `${key} (rejected)`,
            (body) =>
              body.key === key
                ? Promise.reject(
                    new Error(
                      `UPSTREAM_ECHO ${PINNED_PARENT_DIGEST} ${PARENT_HOST}`,
                    ),
                  )
                : undefined,
          ],
        ),
        [
          "NETWORK_PREVIEW_PARENT_DIGEST (failed array)",
          (body) =>
            body.key === "NETWORK_PREVIEW_PARENT_DIGEST"
              ? Response.json({
                  failed: [
                    { error: { message: `UPSTREAM_ECHO ${body.value}` } },
                  ],
                })
              : undefined,
        ],
      ];
      for (const [failingCase, envPostHandler] of cases) {
        const consoleCapture = captureConsole();
        let run: ReturnType<typeof deployRun>;
        let thrown: unknown;
        try {
          run = deployRun(command, { placed: true, envPostHandler });
          try {
            await run.run();
          } catch (error) {
            thrown = error;
          }
        } finally {
          consoleCapture.restore();
        }
        assert.ok(thrown instanceof Error, failingCase);
        assert.match(
          thrown.message,
          /Vercel failed to write preview schema environment variables/,
        );
        assert.equal(run.posted.length, 1);
        assert.match(
          run.posted[0],
          /Vercel failed to write preview schema environment variables/,
        );
        const combined = [
          thrown.message,
          ...run.posted,
          ...consoleCapture.output,
        ].join("\n");
        for (const token of sensitive) {
          assert.ok(!combined.includes(token), `output leaked ${token}`);
        }
        assert.deepEqual(run.deployments, []);
      }
    });
  }

  test("readWriteEndpointHost returns the branch read-write host and fails when missing", async () => {
    const { options } = setup();
    const config = {
      apiKey: "neon-key",
      projectId: "neon-mainnet",
      fetchImpl: options.neonFetchImpl,
    };
    assert.equal(
      await readWriteEndpointHost(config, {
        id: "br-production",
        name: "main",
      }),
      PARENT_HOST,
    );
    await assert.rejects(
      readWriteEndpointHost(
        {
          ...config,
          fetchImpl: async () => Response.json({ endpoints: [] }),
        },
        { id: "br-production", name: "main" },
      ),
      /has no read-write endpoint host/,
    );
  });

  test("close cleanup deletes the five owned preview names and leaves all others untouched", async () => {
    const { options, calls, envs, pull } = setup({ placed: true });
    envs.push(
      ...PLACED_KEYS.map((key) => ({
        id: `owned-${key}`,
        key,
        target: ["preview"],
        gitBranch: "feat/renamed",
        comment: OWNER_COMMENT,
      })),
      ...PLACED_KEYS.map((key) => ({
        id: `other-comment-${key}`,
        key,
        target: ["preview"],
        gitBranch: "feat/x",
        comment: "GitHub-managed preview/gh-99-pr-8",
      })),
      {
        id: "no-comment-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        gitBranch: "feat/x",
      },
      {
        id: "prod-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["production"],
        comment: OWNER_COMMENT,
      },
      {
        id: "multi-target-digest",
        key: "NETWORK_PREVIEW_PARENT_DIGEST",
        target: ["preview", "production"],
        comment: OWNER_COMMENT,
      },
      {
        id: "integration-shared",
        key: "DATABASE_SCHEMA_SHARED",
        target: ["preview"],
        configurationId: "neon-integration",
        comment: OWNER_COMMENT,
      },
      {
        id: "unrelated-owned",
        key: "UNRELATED_VAR",
        target: ["preview"],
        comment: OWNER_COMMENT,
      },
    );
    pull.state = "closed";
    await cleanupClosedPreview(options);
    const deleted = calls
      .filter((call) => call.method === "DELETE")
      .map((call) => call.url.pathname);
    for (const key of PLACED_KEYS) {
      assert.ok(
        deleted.some((pathname) => pathname.endsWith(`/env/owned-${key}`)),
        `expected owned-${key} to be deleted`,
      );
      assert.ok(
        !deleted.some((pathname) =>
          pathname.endsWith(`/env/other-comment-${key}`),
        ),
        `expected other-comment-${key} to remain`,
      );
    }
    assert.ok(
      !deleted.some((pathname) =>
        /no-comment-shared|prod-shared|multi-target-digest|integration-shared|unrelated-owned/.test(
          pathname,
        ),
      ),
    );
  });

  test("no output, comment, or error line holds a URL, host, password, or digest", async () => {
    const consoleCapture = captureConsole();
    const lines: string[] = [];
    const sensitive = [
      PREVIEW_DIRECT_URL,
      PREVIEW_POOLED_URL,
      PREVIEW_HOST,
      PARENT_HOST,
      "secret",
      PINNED_PARENT_DIGEST,
    ];
    try {
      for (const placed of [false, true]) {
        const ok = deployRun("/deploy", { placed });
        await ok.run();
        lines.push(...ok.posted);
      }

      const coreFail = deployRun("/deploy", {
        placed: true,
        failedApp: "core",
      });
      await coreFail.run().catch((error: Error) => lines.push(error.message));
      lines.push(...coreFail.posted);

      for (const sqlHandler of [
        () =>
          Response.json(
            {
              error: `${PREVIEW_DIRECT_URL} ${PARENT_HOST} ${PINNED_PARENT_DIGEST}`,
            },
            { status: 500 },
          ),
        () =>
          Promise.reject(
            new Error(
              `${PREVIEW_DIRECT_URL} ${PARENT_HOST} ${PINNED_PARENT_DIGEST}`,
            ),
          ),
      ]) {
        const fail = deployRun("/deploy", { sqlHandler });
        await fail.run().catch((error: Error) => lines.push(error.message));
        lines.push(...fail.posted);
      }
    } finally {
      consoleCapture.restore();
    }

    const combined = [...lines, ...consoleCapture.output].join("\n");
    for (const token of sensitive) {
      assert.ok(!combined.includes(token), `output leaked ${token}`);
    }
  });

  test("preview entry scripts import only Node built-ins and repo-local modules, never pg", async () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const queue = [
      path.join(root, "scripts/ci/vercel-deploy.mjs"),
      path.join(root, "scripts/ci/preview-db-reset.mjs"),
    ];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      const source = await readFile(file, "utf8");
      for (const [, specifier] of source.matchAll(
        /\b(?:import|export)\b[^'"]*?\bfrom\s+["']([^"']+)["']/g,
      )) {
        if (specifier.startsWith("node:")) continue;
        assert.ok(
          specifier.startsWith("."),
          `${path.relative(root, file)} imports non-builtin package "${specifier}"`,
        );
        const resolved = path.resolve(path.dirname(file), specifier);
        assert.ok(
          resolved.startsWith(`${root}${path.sep}`),
          `${specifier} escapes repository root`,
        );
        queue.push(resolved);
      }
    }
    assert.ok(visited.has(path.join(root, "scripts/agent-db/neon-api.mjs")));
    assert.ok(visited.has(path.join(root, "scripts/ci/preview-resources.ts")));
  });

  for (const command of ["/deploy", "/reset-db", "/deploy --reset-db"]) {
    test(`${command} on a placed copy still pauses before any read when NETWORK_SWITCH_WINDOW_UNTIL is set`, async () => {
      vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", "2026-12-09T11:42Z");
      const run = deployRun(command, { placed: true });
      assert.equal((await run.run()).kind, "paused");
      assert.deepEqual(run.calls, []);
      assert.match(run.posted[0], /until about 11:42 UTC/);
    });
  }

  for (const action of ["closed", "renew", "cleanup"] as const) {
    test(`${action} on a placed preview makes identical calls with NETWORK_SWITCH_WINDOW_UNTIL set or unset`, async () => {
      const recordings: ReturnType<typeof setup>["calls"][] = [];
      for (const value of [undefined, "2026-12-09T11:42Z"]) {
        vi.stubEnv("NETWORK_SWITCH_WINDOW_UNTIL", value);
        const fixture = setup({ placed: true });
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
      assert.deepEqual(recordWire(recordings[1]), recordWire(recordings[0]));
      assert.ok(recordings[0].length > 0);
    });
  }

  for (const command of ["/deploy", "/reset-db", "/deploy --reset-db"]) {
    test(`${command} appends the merge-main hint only when the branch is placed and Core fails`, async () => {
      const placedCoreFail = deployRun(command, {
        placed: true,
        failedApp: "core",
      });
      await assert.rejects(placedCoreFail.run());
      assert.equal(placedCoreFail.posted.length, 1);
      assert.ok(
        placedCoreFail.posted[0].includes(PLACED_PREVIEW_CORE_FAILURE_HINT),
        placedCoreFail.posted[0],
      );

      const unplacedCoreFail = deployRun(command, {
        placed: false,
        failedApp: "core",
      });
      await assert.rejects(unplacedCoreFail.run());
      assert.equal(unplacedCoreFail.posted.length, 1);
      assert.ok(
        !unplacedCoreFail.posted[0].includes(PLACED_PREVIEW_CORE_FAILURE_HINT),
        unplacedCoreFail.posted[0],
      );

      if (command !== "/reset-db") {
        const placedWebFail = deployRun(command, {
          placed: true,
          failedApp: "web",
        });
        await assert.rejects(placedWebFail.run());
        assert.equal(placedWebFail.posted.length, 1);
        assert.ok(
          !placedWebFail.posted[0].includes(PLACED_PREVIEW_CORE_FAILURE_HINT),
          placedWebFail.posted[0],
        );
      }
    });
  }
});
