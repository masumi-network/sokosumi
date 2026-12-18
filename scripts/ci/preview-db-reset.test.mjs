import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it, vi } from "vitest";

import { CLEAR_STRIPE_IDS_SQL } from "../agent-db/clear-stripe-ids.mjs";
import {
  RESET_DB_EXAMPLES,
  resetUsageMessage,
  runDeployWithResetComment,
  runPreviewDbResetComment,
  runResetDbJobComment,
  stripResetDbFlag,
} from "./preview-db-reset.mjs";
import { readPreviewNeonConfigs } from "./preview-resources.ts";
import {
  DEPLOY_EXAMPLES,
  parseNetworkCommand,
  usageMessage,
} from "./vercel-deploy.mjs";

const PULL_REQUEST = {
  state: "open",
  number: 7,
  head: { sha: "deadbeef", ref: "feat/x", repo: { id: 99 } },
  base: { repo: { id: 99 } },
};

// A full SHA, so the fork refusal is not a usage reply.
const FORK_HEAD_SHA = "a".repeat(40);

const NEON_ENV = {
  NEON_API_KEY: "neon-key",
  NEON_PREVIEW_PROJECT_ID_MAINNET: "prj-mainnet",
  NEON_PREVIEW_PROJECT_ID_PREPROD: "prj-preprod",
};

function previewBranch(projectId, overrides = {}) {
  return {
    id: `br-${projectId}`,
    name: "preview/gh-99-pr-7",
    parent_id: `br-${projectId}-parent`,
    default: false,
    protected: false,
    ...overrides,
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

// Each branch has its own direct host, named after its id.
const hostOf = (branchId) => `ep-${branchId}.us-east-1.aws.neon.tech`;

/**
 * Fake Neon API with branch state: search, create, delete, rename, endpoints,
 * connection URIs, the Stripe id clear and operation polling. `*Status` and
 * `*Error` options, keyed by project, make one kind of request fail.
 */
function neonStub({
  branches = {},
  listStatus = {},
  createStatus = {},
  createError = {},
  deleteStatus = {},
  renameStatus = {},
  operationStatus = {},
  operationHttpStatus = {},
  clearStatus = {},
  beforeOperation,
} = {}) {
  const calls = [];
  const projectOf = (branchId) =>
    Object.keys(branches).find((project) =>
      branches[project].some((branch) => branch.id === branchId),
    );
  const operations = (projectId) => [
    { id: `op-${projectId}`, status: "running" },
  ];
  const fetchImpl = async (url, init = {}) => {
    const { pathname, searchParams, hostname } = new URL(url);
    const path = pathname.replace(/^\/api\/v2/, "");
    const method = init.method ?? "GET";
    calls.push({
      method,
      path,
      host: hostname,
      auth: init.headers?.Authorization,
      signal: init.signal,
      search: searchParams.get("search"),
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    // The Stripe id clear: SQL over the branch's direct host.
    if (path === "/sql") {
      const branchId = hostname.split(".")[0].slice("ep-".length);
      const status = clearStatus[projectOf(branchId)] ?? 200;
      return jsonResponse(status, {
        rows: [{ users: 1, organizations: 1, subscriptions: 1 }],
      });
    }
    const [, , projectId, kind, id, action] = path.split("/");
    const list = (branches[projectId] ??= []);
    const index = list.findIndex((branch) => branch.id === id);
    if (kind === "connection_uri") {
      const host = hostOf(searchParams.get("branch_id")).replace(
        /^([^.]+)\./,
        searchParams.get("pooled") === "true" ? "$1-pooler." : "$1.",
      );
      return jsonResponse(200, { uri: `postgresql://role:secret@${host}/db` });
    }
    if (kind === "endpoints" || action === "endpoints") {
      return jsonResponse(200, {
        endpoints: list
          .filter((branch) => kind === "endpoints" || branch.id === id)
          .map((branch) => ({
            branch_id: branch.id,
            type: "read_write",
            host: hostOf(branch.id),
          })),
      });
    }
    if (kind === "branches" && id === undefined && method === "POST") {
      if (createError[projectId]) throw createError[projectId];
      if (createStatus[projectId]) {
        const status = createStatus[projectId];
        return jsonResponse(status, { message: `create failed ${status}.` });
      }
      const branch = {
        id: `br-${projectId}-copy`,
        default: false,
        protected: false,
        ...JSON.parse(init.body).branch,
      };
      list.push(branch);
      return jsonResponse(201, { branch, operations: operations(projectId) });
    }
    if (kind === "branches" && id === undefined) {
      if (listStatus[projectId]) {
        return jsonResponse(listStatus[projectId], { message: "bad key" });
      }
      const search = searchParams.get("search") ?? "";
      return jsonResponse(200, {
        branches: list.filter((branch) => branch.name.includes(search)),
      });
    }
    if (kind === "branches" && !action && method === "DELETE") {
      if (deleteStatus[projectId]) {
        const status = deleteStatus[projectId];
        return jsonResponse(status, { message: `delete failed ${status}.` });
      }
      list.splice(index, 1);
      return jsonResponse(200, { operations: operations(projectId) });
    }
    if (kind === "branches" && !action && method === "PATCH") {
      if (renameStatus[projectId]) {
        const status = renameStatus[projectId];
        return jsonResponse(status, { message: `rename failed ${status}.` });
      }
      Object.assign(list[index], JSON.parse(init.body).branch);
      return jsonResponse(200, { branch: list[index] });
    }
    if (kind === "branches" && !action) {
      // Parents are the projects' protected default branches.
      return jsonResponse(200, {
        branch:
          list[index] ??
          (id.endsWith("-parent")
            ? { id, name: "main", default: true, protected: true }
            : undefined),
      });
    }
    if (kind === "operations") {
      await beforeOperation?.(projectId);
      if (operationHttpStatus[projectId]) {
        return jsonResponse(operationHttpStatus[projectId], {
          message: "no such operation",
        });
      }
      return jsonResponse(200, {
        operation: { id, status: operationStatus[projectId] ?? "finished" },
      });
    }
    throw new Error(`unexpected Neon call ${method} ${path}`);
  };
  return { calls, fetchImpl, branches };
}

function setup({
  commentBody = "/reset-db mainnet",
  neon = {},
  ...overrides
} = {}) {
  const posted = [];
  const reactions = [];
  const created = [];
  const stub = neonStub({
    branches: {
      "prj-mainnet": [
        previewBranch("prj-mainnet"),
        previewBranch("prj-mainnet", {
          id: "br-decoy",
          name: "preview/gh-99-pr-7-2",
        }),
      ],
    },
    ...neon,
  });
  const options = {
    commentBody,
    isPullRequest: true,
    commentAuthor: "alice",
    repoId: 99,
    readPermission: async () => "write",
    readPullRequest: async () => PULL_REQUEST,
    neonEnv: NEON_ENV,
    neonFetchImpl: stub.fetchImpl,
    sleep: async () => {},
    prepareResources: async () => {},
    createDeployment: async (input) => {
      created.push(input);
      return { id: `dpl_${input.target.name}`, readyState: "READY" };
    },
    pollDeployment: async (deployment) => deployment,
    postComment: async (body) => {
      posted.push(body);
    },
    addReaction: async (content) => {
      reactions.push(content);
    },
    ...overrides,
  };
  return {
    options,
    posted,
    reactions,
    created,
    neonCalls: stub.calls,
    branches: stub.branches,
  };
}

/** The branch creations, which a reset makes once per network. */
function createCalls(neonCalls) {
  return neonCalls.filter(
    (call) => call.method === "POST" && call.path.endsWith("/branches"),
  );
}

describe("parseNetworkCommand for /reset-db", () => {
  it("parses networks and ignores other commands", () => {
    // `all` is still accepted and means nothing more than mainnet.
    assert.deepEqual(parseNetworkCommand("/reset-db all", "/reset-db"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("/reset-db preprod", "/reset-db"), {
      kind: "run",
      networks: ["preprod"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("/reset-db", "/reset-db"), {
      kind: "run",
      networks: ["mainnet"],
      sha: null,
    });
    assert.deepEqual(parseNetworkCommand("/reset-db staging", "/reset-db"), {
      kind: "usage",
    });
    assert.deepEqual(parseNetworkCommand("/deploy mainnet", "/reset-db"), {
      kind: "ignore",
    });
    assert.deepEqual(parseNetworkCommand("/reset-db-mainnet", "/reset-db"), {
      kind: "ignore",
    });
  });
});

describe("readPreviewNeonConfigs", () => {
  it("returns one config per requested network, with the org key", () => {
    assert.deepEqual(readPreviewNeonConfigs(NEON_ENV, ["mainnet", "preprod"]), [
      {
        network: "mainnet",
        config: { apiKey: "neon-key", projectId: "prj-mainnet" },
      },
      {
        network: "preprod",
        config: { apiKey: "neon-key", projectId: "prj-preprod" },
      },
    ]);
  });

  it("fails without the Neon key or a requested network's project id", () => {
    assert.throws(
      () => readPreviewNeonConfigs({}, ["mainnet"]),
      /^Error: NEON_API_KEY is not set$/,
    );
    assert.throws(
      () => readPreviewNeonConfigs({ NEON_API_KEY: "neon-key" }, ["mainnet"]),
      /^Error: NEON_PREVIEW_PROJECT_ID_MAINNET is not set$/,
    );
    assert.throws(
      () =>
        readPreviewNeonConfigs({ ...NEON_ENV, NEON_API_KEY: " " }, ["mainnet"]),
      /NEON_API_KEY is not set/,
    );
  });
});

describe("runPreviewDbResetComment", () => {
  it("ignores comments that are not /reset-db", async () => {
    const { options, posted, neonCalls } = setup({
      commentBody: "/deploy mainnet",
    });
    assert.deepEqual(await runPreviewDbResetComment(options), {
      kind: "ignore",
    });
    assert.deepEqual(posted, []);
    assert.deepEqual(neonCalls, []);
  });

  it("refuses commenters without write access", async () => {
    const { options, posted, neonCalls } = setup({
      readPermission: async () => "read",
    });
    assert.deepEqual(await runPreviewDbResetComment(options), {
      kind: "denied",
    });
    assert.deepEqual(posted, [
      "Only people with write access to this repository can reset preview databases.",
    ]);
    assert.deepEqual(neonCalls, []);
  });

  it("replies with usage for an unknown word after /reset-db", async () => {
    const { options, posted } = setup({ commentBody: "/reset-db staging" });
    assert.deepEqual(await runPreviewDbResetComment(options), {
      kind: "usage",
    });
    assert.deepEqual(posted, [resetUsageMessage()]);
  });

  it("refuses fork pull requests", async () => {
    const { options, posted, neonCalls } = setup({
      readPullRequest: async () => ({
        ...PULL_REQUEST,
        head: { ...PULL_REQUEST.head, repo: { id: 2 } },
      }),
    });
    assert.deepEqual(await runPreviewDbResetComment(options), {
      kind: "fork",
    });
    assert.deepEqual(posted, [
      "`/reset-db` is only available for branches in this repository, not forks.",
    ]);
    assert.deepEqual(neonCalls, []);
  });

  it("refuses fork pull requests even with the approved head SHA", async () => {
    // A reset redeploys the current head, so a SHA cannot approve it.
    const forkPull = async () => ({
      ...PULL_REQUEST,
      head: { ...PULL_REQUEST.head, sha: FORK_HEAD_SHA, repo: { id: 2 } },
    });
    for (const commentBody of [
      `/reset-db mainnet ${FORK_HEAD_SHA}`,
      `/deploy mainnet ${FORK_HEAD_SHA} --reset-db`,
    ]) {
      const { options, posted, neonCalls, created } = setup({
        commentBody,
        readPullRequest: forkPull,
      });
      assert.deepEqual(await runResetDbJobComment(options), { kind: "fork" });
      assert.match(posted[0], /not forks/);
      assert.deepEqual(neonCalls, []);
      assert.deepEqual(created, []);
    }
  });

  it("waits between operation polls with the given sleep", async () => {
    const slept = [];
    const { options } = setup({
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    await runPreviewDbResetComment(options);
    // One poll for the new copy, one for deleting the old branch.
    assert.deepEqual(slept, [5000, 5000]);
  });

  it("swaps in a cleared new copy of the parent, then redeploys Core only", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    let prepared = 0;
    const { options, posted, reactions, created, neonCalls, branches } = setup({
      prepareResources: async () => {
        prepared += 1;
      },
    });
    const result = await runPreviewDbResetComment(options);

    assert.equal(result.kind, "reset");
    assert.equal(result.branchName, "preview/gh-99-pr-7");
    // Every write in order: the copy is created and cleared under its
    // pending name; only then does the old branch go and the copy take
    // the name.
    assert.deepEqual(
      neonCalls
        .filter(({ method, path }) => method !== "GET" || path === "/sql")
        .map(({ method, path, body }) => [
          method,
          path,
          body?.branch?.name ?? body?.query,
        ]),
      [
        [
          "POST",
          "/projects/prj-mainnet/branches",
          "preview/gh-99-pr-7-stripe-pending",
        ],
        ["POST", "/sql", CLEAR_STRIPE_IDS_SQL],
        ["DELETE", "/projects/prj-mainnet/branches/br-prj-mainnet", undefined],
        [
          "PATCH",
          "/projects/prj-mainnet/branches/br-prj-mainnet-copy",
          "preview/gh-99-pr-7",
        ],
      ],
    );
    assert.equal(
      createCalls(neonCalls)[0].body.branch.parent_id,
      "br-prj-mainnet-parent",
    );
    assert.deepEqual(
      branches["prj-mainnet"].map(({ id, name }) => [id, name]),
      [
        ["br-decoy", "preview/gh-99-pr-7-2"],
        ["br-prj-mainnet-copy", "preview/gh-99-pr-7"],
      ],
    );
    // Checked before the swap, saved again after it for the new URLs.
    assert.equal(prepared, 2);
    // The Stripe id clear authenticates its SQL with the connection string.
    for (const call of neonCalls.filter(({ path }) => path !== "/sql")) {
      assert.equal(call.auth, "Bearer neon-key", call.path);
    }
    // Each Neon request gets its own 30-second limit. The workflow's
    // timeout-minutes counts on it.
    assert.ok(timeout.mock.calls.every(([ms]) => ms === 30_000));
    const signals = new Set(timeout.mock.results.map(({ value }) => value));
    assert.ok(neonCalls.every(({ signal }) => signals.has(signal)));
    assert.deepEqual(
      created.map((input) => [input.target.name, input.ref, input.sha]),
      [["sokosumi-core-mainnet", "feat/x", "deadbeef"]],
    );
    assert.deepEqual(posted, [
      "Reset `preview/gh-99-pr-7` to its parent on mainnet and redeployed Core. If the migration step failed in the build log, fix the migration first.",
    ]);
    assert.deepEqual(reactions, ["eyes", "rocket"]);
  });

  it("waits for the Neon operation to finish before it redeploys Core", async () => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    let markPolled;
    const polled = new Promise((resolve) => {
      markPolled = resolve;
    });
    const { options, created } = setup({
      commentBody: "/reset-db mainnet",
      neon: {
        beforeOperation: async () => {
          markPolled();
          await held;
        },
      },
    });

    const run = runPreviewDbResetComment(options);
    await Promise.race([polled, run]);
    assert.deepEqual(created, []);
    release();
    await run;
    assert.deepEqual(
      created.map((input) => input.target.name),
      ["sokosumi-core-mainnet"],
    );
  });

  it("resets nothing when the Neon key is missing", async () => {
    const { NEON_API_KEY: _unset, ...neonEnv } = NEON_ENV;
    const { options, posted, reactions, created, neonCalls } = setup({
      neonEnv,
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /NEON_API_KEY is not set/,
    );
    assert.deepEqual(neonCalls, []);
    assert.deepEqual(created, []);
    assert.deepEqual(posted, [
      "`/reset-db` failed: NEON_API_KEY is not set. Nothing was reset.",
    ]);
    assert.deepEqual(reactions, ["eyes"]);
  });

  it("resets nothing when a requested network has no project id", async () => {
    const { NEON_PREVIEW_PROJECT_ID_MAINNET: _unset, ...neonEnv } = NEON_ENV;
    const { options, posted, neonCalls } = setup({ neonEnv });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /NEON_PREVIEW_PROJECT_ID_MAINNET is not set/,
    );
    assert.deepEqual(neonCalls, []);
    assert.deepEqual(posted, [
      "`/reset-db` failed: NEON_PREVIEW_PROJECT_ID_MAINNET is not set. Nothing was reset.",
    ]);
  });

  it("names the network whose branch lookup fails", async () => {
    const { options, posted, neonCalls } = setup({
      neon: { listStatus: { "prj-mainnet": 401 } },
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /Neon answered 401/,
    );
    assert.deepEqual(createCalls(neonCalls), []);
    // The reply is public, so it leaves out the request path with its ids.
    assert.deepEqual(posted, [
      "`/reset-db` failed: mainnet: the branch lookup failed: Neon answered 401: bad key. Nothing was reset.",
    ]);
  });

  it("resets nothing when one network has no branch with the exact name", async () => {
    const { options, posted, created, neonCalls } = setup({
      neon: {
        branches: {
          "prj-mainnet": [
            previewBranch("prj-mainnet", { name: "preview/gh-99-pr-7-2" }),
          ],
        },
      },
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /mainnet: No Neon branch `preview\/gh-99-pr-7` in the preview project/,
    );
    assert.deepEqual(createCalls(neonCalls), []);
    assert.deepEqual(created, []);
    assert.deepEqual(posted, [
      "`/reset-db` failed: mainnet: No Neon branch `preview/gh-99-pr-7` in the preview project. Comment /deploy to create it. Nothing was reset.",
    ]);
  });

  it("refuses a protected branch before it replaces it", async () => {
    const { options, posted, neonCalls } = setup({
      neon: {
        branches: {
          "prj-mainnet": [previewBranch("prj-mainnet", { protected: true })],
        },
      },
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /Refusing to reset protected\/default branch "preview\/gh-99-pr-7"/,
    );
    assert.deepEqual(createCalls(neonCalls), []);
    assert.deepEqual(posted, [
      '`/reset-db` failed: mainnet: Refusing to reset protected/default branch "preview/gh-99-pr-7". Nothing was reset.',
    ]);
  });

  it("says nothing was reset when Neon refuses the new copy", async () => {
    // A lock, a rate limit, or a 503 also means that Neon did not act, but it
    // clears by itself, so the reply says to try again.
    const refused = "`preview/gh-99-pr-7` on mainnet keeps its data.";
    const busy =
      "Neon was busy, and `preview/gh-99-pr-7` on mainnet keeps its data.";
    for (const [commentBody, status, creates, reason, advice] of [
      ["/reset-db", 409, 1, refused, "once the cause is fixed"],
      ["/reset-db", 429, 1, busy, "to try again"],
      ["/reset-db mainnet", 423, 5, busy, "to try again"],
      ["/reset-db all", 503, 1, busy, "to try again"],
    ]) {
      const { options, posted, neonCalls, branches } = setup({
        commentBody,
        neon: { createStatus: { "prj-mainnet": status } },
      });
      await assert.rejects(
        () => runPreviewDbResetComment(options),
        new RegExp(`Neon answered ${status}`),
      );
      assert.equal(createCalls(neonCalls).length, creates);
      assert.equal(branches["prj-mainnet"][0].name, "preview/gh-99-pr-7");
      assert.deepEqual(posted, [
        `\`/reset-db\` failed: mainnet: creating the new copy failed: Neon answered ${status}: create failed ${status}. ${reason} Nothing was reset. Comment \`/reset-db\` ${advice}.`,
      ]);
    }
  });

  it("asks for another reset when the new copy's operation failed", async () => {
    const { options, posted, created, branches } = setup({
      neon: { operationStatus: { "prj-mainnet": "failed" } },
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /op-prj-mainnet ended failed/,
    );
    assert.deepEqual(created, []);
    assert.ok(
      branches["prj-mainnet"].some(({ id }) => id === "br-prj-mainnet"),
    );
    assert.deepEqual(posted, [
      "`/reset-db` failed: mainnet: creating the new copy failed: Neon operation op-prj-mainnet ended failed. `preview/gh-99-pr-7` on mainnet keeps its data. Nothing was reset. Comment `/reset-db` to try again.",
    ]);
  });

  it("asks for another reset when a create request may have reached Neon", async () => {
    for (const [neon, reason] of [
      [
        { createError: { "prj-mainnet": new TypeError("fetch failed") } },
        "creating the new copy failed: fetch failed.",
      ],
      [
        { createStatus: { "prj-mainnet": 502 } },
        "creating the new copy failed: Neon answered 502: create failed 502.",
      ],
    ]) {
      const { options, posted, created } = setup({
        commentBody: "/reset-db mainnet",
        neon,
      });
      await assert.rejects(() => runPreviewDbResetComment(options));
      assert.deepEqual(created, []);
      assert.deepEqual(posted, [
        `\`/reset-db\` failed: mainnet: ${reason} \`preview/gh-99-pr-7\` on mainnet keeps its data. Nothing was reset. Comment \`/reset-db\` to try again.`,
      ]);
    }
  });

  it("never lets the branch in use hold uncleared data: a failed clear leaves it untouched", async () => {
    const { options, posted, created, neonCalls, branches } = setup({
      neon: { clearStatus: { "prj-mainnet": 500 } },
    });
    await assert.rejects(() => runPreviewDbResetComment(options));
    assert.deepEqual(created, []);
    // The branch deployments use was neither restored, renamed nor deleted.
    assert.ok(
      !neonCalls.some(
        ({ method, path }) =>
          method !== "GET" &&
          path.startsWith("/projects/prj-mainnet/branches/br-prj-mainnet") &&
          !path.includes("-copy"),
      ),
    );
    assert.deepEqual(
      branches["prj-mainnet"].map(({ id, name }) => [id, name]),
      [
        ["br-prj-mainnet", "preview/gh-99-pr-7"],
        ["br-decoy", "preview/gh-99-pr-7-2"],
        ["br-prj-mainnet-copy", "preview/gh-99-pr-7-stripe-pending"],
      ],
    );
    assert.deepEqual(posted, [
      "`/reset-db` failed: mainnet: clearing the Stripe ids failed: Clearing Stripe ids failed (HTTP 500). `preview/gh-99-pr-7` on mainnet keeps its data. Nothing was reset. Comment `/reset-db` to try again.",
    ]);
  });

  it("says the swap may be unfinished when the old branch cannot be removed", async () => {
    const { options, posted, created, branches } = setup({
      neon: { deleteStatus: { "prj-mainnet": 500 } },
    });
    await assert.rejects(() => runPreviewDbResetComment(options));
    assert.deepEqual(created, []);
    assert.equal(
      branches["prj-mainnet"].at(-1).name,
      "preview/gh-99-pr-7-stripe-pending",
    );
    assert.deepEqual(posted, [
      "`/reset-db` failed: mainnet: removing the old branch failed: Neon answered 500: delete failed 500. The new copy on mainnet is cleared, but `preview/gh-99-pr-7` may have no database until the swap finishes. Comment `/reset-db` to try again.",
    ]);
  });

  it("replaces a pending copy an earlier reset left with a fresh one", async () => {
    // The earlier reset removed the old branch, then failed to rename.
    const { options, created, neonCalls, branches } = setup({
      neon: {
        branches: {
          "prj-mainnet": [
            previewBranch("prj-mainnet", {
              id: "br-stale",
              name: "preview/gh-99-pr-7-stripe-pending",
            }),
          ],
        },
      },
    });
    await runPreviewDbResetComment(options);
    assert.deepEqual(
      neonCalls
        .filter(({ method, path }) => method !== "GET" || path === "/sql")
        .map(({ method, path }) => `${method} ${path}`),
      [
        "DELETE /projects/prj-mainnet/branches/br-stale",
        "POST /projects/prj-mainnet/branches",
        "POST /sql",
        "PATCH /projects/prj-mainnet/branches/br-prj-mainnet-copy",
      ],
    );
    assert.deepEqual(
      branches["prj-mainnet"].map(({ id, name }) => [id, name]),
      [["br-prj-mainnet-copy", "preview/gh-99-pr-7"]],
    );
    assert.equal(created.length, 1);
  });

  it("says the reset happened when saving the new URLs fails", async () => {
    let calls = 0;
    const { options, posted, created } = setup({
      prepareResources: async () => {
        calls += 1;
        if (calls === 2) throw new Error("Vercel is down");
      },
    });
    await assert.rejects(() => runPreviewDbResetComment(options));
    assert.deepEqual(created, []);
    assert.deepEqual(posted, [
      "`/reset-db` failed: `preview/gh-99-pr-7` was reset on mainnet, but saving its preview database variables failed: Vercel is down. Comment `/deploy` to save them and deploy.",
    ]);
  });

  it("keeps the success reply when the rocket reaction fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { options, posted } = setup({
      commentBody: "/reset-db mainnet",
      addReaction: async (content) => {
        if (content === "rocket") {
          throw new Error("GitHub 502: {}");
        }
      },
    });
    const result = await runPreviewDbResetComment(options);
    assert.equal(result.kind, "reset");
    assert.deepEqual(posted, [
      "Reset `preview/gh-99-pr-7` to its parent on mainnet and redeployed Core. If the migration step failed in the build log, fix the migration first.",
    ]);
    assert.equal(warn.mock.calls.length, 1);
  });

  it("does not reply failed when only the success reply fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { options, reactions } = setup({
      commentBody: "/reset-db mainnet",
      postComment: async () => {
        throw new Error("GitHub 502: {}");
      },
    });
    const result = await runPreviewDbResetComment(options);
    assert.equal(result.kind, "reset");
    assert.deepEqual(reactions, ["eyes", "rocket"]);
    assert.deepEqual(warn.mock.calls, [
      ["Success reply failed: GitHub 502: {}."],
    ]);
  });

  it("says the reset happened when the Core redeploy fails", async () => {
    const { options, posted, reactions } = setup({
      commentBody: "/reset-db mainnet",
      prepareResources: async () => {},
      createDeployment: async (input) => ({
        id: `dpl_${input.target.name}`,
        readyState: "ERROR",
      }),
    });
    await assert.rejects(
      () => runPreviewDbResetComment(options),
      /but the Core redeploy failed: sokosumi-core-mainnet \(ERROR\)/,
    );
    assert.deepEqual(posted, [
      "`/reset-db` failed: `preview/gh-99-pr-7` was reset on mainnet, but the Core redeploy failed: sokosumi-core-mainnet (ERROR). If the migration step failed in the build log, fix the migration first. Then comment `/deploy` to run the migrations.",
    ]);
    assert.deepEqual(reactions, ["eyes"]);
  });

  it("says the reset happened when the Vercel request fails", async () => {
    const { options, posted } = setup({
      prepareResources: async () => {},
      createDeployment: async () => {
        throw new Error("Vercel 500");
      },
    });
    await assert.rejects(() => runPreviewDbResetComment(options));
    assert.equal(posted.length, 1);
    assert.match(
      posted[0],
      /^`\/reset-db` failed: `preview\/gh-99-pr-7` was reset on mainnet, but the Core redeploy failed: Vercel 500\. .* Then comment `\/deploy` to run the migrations\.$/,
    );
  });
});

describe("the frozen Preprod", () => {
  const PREPROD_COMMENTS = [
    "/reset-db preprod",
    "/reset-db PREPROD",
    "/deploy preprod --reset-db",
    "/deploy --reset-db preprod",
    `/deploy preprod ${FORK_HEAD_SHA} --reset-db`,
    `/reset-db preprod ${FORK_HEAD_SHA}`,
  ];

  for (const commentBody of PREPROD_COMMENTS) {
    it(`answers \`${commentBody}\` and resets and deploys nothing`, async () => {
      const { options, posted, reactions, created, neonCalls } = setup({
        commentBody,
        listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
        prepareResources: async () => {
          throw new Error("must not prepare");
        },
      });
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "preprod-frozen");
      assert.equal(posted.length, 1);
      assert.match(posted[0], /old Preprod is frozen/);
      assert.match(posted[0], /Nothing was deployed or reset on Preprod/);
      assert.deepEqual(reactions, []);
      assert.deepEqual(created, []);
      assert.deepEqual(neonCalls, []);
    });
  }

  for (const commentBody of [
    "/reset-db mainnet preprod",
    "/reset-db preprod mainnet",
  ]) {
    it(`resets Mainnet only for \`${commentBody}\` and says Preprod was skipped`, async () => {
      const { options, posted, created, neonCalls } = setup({ commentBody });
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "reset");
      assert.equal(posted.length, 2);
      assert.match(posted[0], /old Preprod is frozen/);
      assert.match(posted[1], /on mainnet and redeployed Core/);
      assert.deepEqual(
        createCalls(neonCalls).map((call) => call.path),
        ["/projects/prj-mainnet/branches"],
      );
      assert.deepEqual(
        created.map((input) => input.target.name),
        ["sokosumi-core-mainnet"],
      );
    });
  }

  it("deploys Mainnet only for `/deploy mainnet preprod --reset-db`", async () => {
    const { options, posted, created, neonCalls } = setup({
      commentBody: "/deploy mainnet preprod --reset-db",
    });
    const result = await runResetDbJobComment(options);
    assert.equal(result.kind, "reset");
    assert.match(posted[0], /old Preprod is frozen/);
    assert.equal(createCalls(neonCalls).length, 1);
    assert.deepEqual(
      [...new Set(created.map((input) => input.target.network))],
      ["mainnet"],
    );
  });

  for (const commentBody of [
    "/reset-db mainnet preprod",
    "/deploy mainnet preprod --reset-db",
    "/deploy preprod --reset-db mainnet",
  ]) {
    it(`still resets Mainnet for \`${commentBody}\` when every comment fails with a 502`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { options, reactions, created, neonCalls } = setup({
        commentBody,
        postComment: async () => {
          throw new Error("GitHub 502: {}");
        },
      });
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "reset");
      assert.equal(createCalls(neonCalls).length, 1);
      assert.deepEqual(
        [...new Set(created.map((input) => input.target.network))],
        ["mainnet"],
      );
      assert.deepEqual(reactions, ["eyes", "rocket"]);
    });
  }

  it("names no Preprod in the /reset-db help", () => {
    assert.doesNotMatch(resetUsageMessage(), /`\/reset-db preprod`/);
    assert.match(resetUsageMessage(), /old Preprod is frozen/);
  });
});

describe("stripResetDbFlag", () => {
  it("drops the flag from a /deploy first line and ignores other comments", () => {
    for (const [body, expected] of [
      ["/deploy all --reset-db", "/deploy all"],
      ["/deploy --reset-db preprod", "/deploy preprod"],
      ["/deploy --reset-db", "/deploy"],
      ["  /DEPLOY mainnet --RESET-DB\nsee above", "/DEPLOY mainnet"],
      ["\uFEFF/deploy all --reset-db", "/deploy all"],
      ["/deploy all", null],
      ["/deploy all\n--reset-db", null],
      ["/deploy all --reset-dbx", null],
      ["/reset-db all --reset-db", null],
      ["please /deploy all --reset-db", null],
      ["", null],
      [undefined, null],
    ]) {
      assert.equal(stripResetDbFlag(body), expected, JSON.stringify(body));
    }
  });
});

describe("runDeployWithResetComment", () => {
  function deployReset(overrides = {}) {
    return setup({
      commentBody: "/deploy mainnet --reset-db",
      listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
      ...overrides,
    });
  }

  it("resets the preview branch, then deploys like /deploy", async () => {
    const { options, posted, reactions, created, neonCalls } = deployReset();
    const result = await runDeployWithResetComment(options);

    assert.equal(result.kind, "reset");
    assert.deepEqual(
      createCalls(neonCalls).map((call) => call.path),
      ["/projects/prj-mainnet/branches"],
    );
    assert.deepEqual(
      created.map((input) => [input.target.network, input.target.app]),
      [
        ["mainnet", "web"],
        ["mainnet", "core"],
        ["mainnet", "cmo"],
      ],
    );
    assert.deepEqual(posted, [
      "Reset `preview/gh-99-pr-7` to its parent on mainnet and deployed the previews. If the migration step failed in the build log, fix the migration first.",
    ]);
    assert.deepEqual(reactions, ["eyes", "rocket"]);
  });

  it("shows help without resetting or deploying for an unknown word", async () => {
    const { options, posted, created, neonCalls } = deployReset({
      commentBody: "/deploy staging --reset-db",
    });
    const result = await runDeployWithResetComment(options);
    assert.equal(result.kind, "usage");
    assert.deepEqual(posted, [usageMessage()]);
    assert.deepEqual(created, []);
    assert.deepEqual(neonCalls, []);
  });

  it("refuses --force: a reset needs the branch an earlier /deploy made", async () => {
    const { options, posted, created, neonCalls } = deployReset({
      commentBody: "/deploy mainnet --reset-db --force",
    });
    const result = await runDeployWithResetComment(options);
    assert.equal(result.kind, "usage");
    assert.deepEqual(posted, [usageMessage()]);
    assert.deepEqual(created, []);
    assert.deepEqual(neonCalls, []);
  });

  it("gives the /deploy form in the retry advice", async () => {
    const { options, posted, created } = deployReset({
      neon: { createStatus: { "prj-mainnet": 409 } },
    });
    await assert.rejects(() => runDeployWithResetComment(options));
    assert.deepEqual(created, []);
    assert.deepEqual(posted, [
      "Preview deploy failed: mainnet: creating the new copy failed: Neon answered 409: create failed 409. `preview/gh-99-pr-7` on mainnet keeps its data. Nothing was reset. Comment `/deploy --reset-db` once the cause is fixed.",
    ]);
  });

  it("says the reset happened when the preview deploy fails", async () => {
    for (const [failedApp, next] of [
      ["web", "Core ran the migrations. Comment `/deploy` to deploy again."],
      [
        "core",
        "If the migration step failed in the build log, fix the migration first. Then comment `/deploy` to run the migrations.",
      ],
    ]) {
      const { options, posted } = deployReset({
        commentBody: "/deploy mainnet --reset-db",
        prepareResources: async () => {},
        createDeployment: async (input) => ({
          id: `dpl_${input.target.name}`,
          readyState: input.target.app === failedApp ? "ERROR" : "READY",
        }),
      });
      await assert.rejects(() => runDeployWithResetComment(options));
      assert.equal(posted.length, 1);
      const prefix =
        "Preview deploy failed: `preview/gh-99-pr-7` was reset on mainnet, but the preview deploy failed: ";
      assert.ok(posted[0].startsWith(prefix), posted[0]);
      assert.match(posted[0].slice(prefix.length), /^\S+ \(ERROR\)\. /);
      assert.ok(posted[0].endsWith(` (ERROR). ${next}`), posted[0]);
    }
  });

  it("runs a plain /deploy when the flag is not on the first line", async () => {
    const { options, posted, reactions, created, neonCalls } = deployReset({
      commentBody: "/deploy mainnet\nno --reset-db this time",
    });
    const result = await runDeployWithResetComment(options);
    assert.equal(result.kind, "deploy");
    assert.deepEqual(neonCalls, []);
    assert.deepEqual(
      created.map((input) => input.target.app),
      ["web", "core", "cmo"],
    );
    assert.deepEqual(posted, []);
    assert.deepEqual(reactions, ["eyes", "rocket"]);
  });
});

describe("runResetDbJobComment", () => {
  it("sends /deploy comments to the deploy flow and the rest to /reset-db", async () => {
    for (const [commentBody, restores, apps] of [
      ["/deploy mainnet --reset-db", 1, ["web", "core", "cmo"]],
      ["/deploy mainnet\n--reset-db", 0, ["web", "core", "cmo"]],
      ["/reset-db mainnet", 1, ["core"]],
    ]) {
      const { options, created, neonCalls } = setup({
        commentBody,
        listFiles: async () => [{ filename: "apps/core/src/index.ts" }],
      });
      await runResetDbJobComment(options);
      assert.equal(createCalls(neonCalls).length, restores, commentBody);
      assert.deepEqual(
        created.map((input) => input.target.app),
        apps,
        commentBody,
      );
    }
  });
});

describe("the /reset-db script", () => {
  // The workflow runs the file itself. If it stopped running as a script, the
  // job would pass without a reply.
  it("runs the command when started as a script", () => {
    const run = spawnSync(
      process.execPath,
      [new URL("./preview-db-reset.mjs", import.meta.url).pathname],
      { env: { PATH: process.env.PATH }, encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.match(run.stderr, /VERCEL_TOKEN is required/);
  });

  // The job starts the script for `/deploy --reset-db` too, so the script
  // must route those comments to the deploy flow.
  it("runs /deploy --reset-db comments when started as a script", (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "reset-db-cli-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const eventPath = path.join(dir, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({
        comment: {
          body: "/deploy mainnet --reset-db",
          user: { login: "alice" },
          id: 1,
        },
        issue: { number: 7, pull_request: {} },
        repository: { id: 99 },
      }),
    );
    // Answers GitHub and prints each posted comment. Neon is never reached,
    // because the Neon variables are unset.
    const stubPath = path.join(dir, "fetch-stub.mjs");
    writeFileSync(
      stubPath,
      `const pullRequest = ${JSON.stringify(PULL_REQUEST)};
globalThis.fetch = async (url, init = {}) => {
  const json = (body) => new Response(JSON.stringify(body), { status: 200 });
  if (url.endsWith("/permission")) return json({ permission: "write" });
  if (url.endsWith("/pulls/7")) return json(pullRequest);
  if (url.endsWith("/issues/7/comments")) {
    console.log("COMMENT " + JSON.parse(init.body).body);
  }
  return json({});
};
`,
    );
    const run = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(stubPath).href,
        new URL("./preview-db-reset.mjs", import.meta.url).pathname,
      ],
      {
        env: {
          PATH: process.env.PATH,
          VERCEL_TOKEN: "vercel-token",
          GITHUB_TOKEN: "github-token",
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_EVENT_PATH: eventPath,
        },
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 1, run.stderr);
    assert.match(
      run.stdout,
      /^COMMENT Preview deploy failed: NEON_API_KEY is not set\. Nothing was reset\.$/m,
    );
  });
});

// Ticket 39-1: `/deploy --reset-db` and `/reset-db` take no Network word.
describe("the reset state table without a Network word", () => {
  const RESTORE = ["/projects/prj-mainnet/branches"];
  const CORE_FILES = [{ filename: "apps/core/src/index.ts" }];
  const SAME_REPO_HEAD = { ...PULL_REQUEST.head, sha: FORK_HEAD_SHA };
  const FORK_PULL = {
    ...PULL_REQUEST,
    head: { ...SAME_REPO_HEAD, repo: { id: 2 } },
  };

  function job(commentBody, overrides = {}) {
    return setup({
      commentBody,
      listFiles: async () => CORE_FILES,
      readPullRequest: async () => ({
        ...PULL_REQUEST,
        head: SAME_REPO_HEAD,
      }),
      ...overrides,
    });
  }

  /** Every command a reply prints runs when the workflow parses it. */
  function assertPrintedCommandsRun(text) {
    let printed = 0;
    for (const [, span] of text.matchAll(/`(\/(?:deploy|reset-db)[^`]*)`/g)) {
      const body = stripResetDbFlag(span) ?? span;
      const command = body.split(/\s+/)[0];
      assert.equal(
        parseNetworkCommand(body.replace("<sha>", FORK_HEAD_SHA), command, {
          allowForce: command === "/deploy",
        }).kind,
        "run",
        `${span} in: ${text}`,
      );
      printed += 1;
    }
    assert.ok(printed > 0, text);
  }

  for (const commentBody of [
    "/deploy --reset-db",
    "/deploy mainnet --reset-db",
    "/deploy all --reset-db",
    "/deploy --RESET-DB all",
    `/deploy --reset-db ${FORK_HEAD_SHA}`,
  ]) {
    it(`resets the preview branch, then deploys web, core and CMO for \`${commentBody}\``, async () => {
      const { options, posted, reactions, created, neonCalls } =
        job(commentBody);
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "reset");
      assert.deepEqual(
        createCalls(neonCalls).map((call) => call.path),
        RESTORE,
      );
      assert.deepEqual(
        [
          ...new Set(
            neonCalls
              .filter((call) => call.path !== "/sql")
              .map((call) => call.path.split("/")[2]),
          ),
        ],
        ["prj-mainnet"],
      );
      assert.deepEqual(
        created.map((input) => `${input.target.network}:${input.target.app}`),
        ["mainnet:web", "mainnet:core", "mainnet:cmo"],
      );
      assert.deepEqual(posted, [
        "Reset `preview/gh-99-pr-7` to its parent on mainnet and deployed the previews. If the migration step failed in the build log, fix the migration first.",
      ]);
      assert.deepEqual(reactions, ["eyes", "rocket"]);
    });
  }

  for (const commentBody of [
    "/reset-db",
    "/reset-db mainnet",
    "/reset-db all",
    "/RESET-DB ALL",
    `/reset-db ${FORK_HEAD_SHA}`,
  ]) {
    it(`resets the preview branch, then redeploys Core only for \`${commentBody}\``, async () => {
      const { options, posted, reactions, created, neonCalls } =
        job(commentBody);
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "reset");
      assert.deepEqual(
        createCalls(neonCalls).map((call) => call.path),
        RESTORE,
      );
      assert.deepEqual(
        created.map((input) => `${input.target.network}:${input.target.app}`),
        ["mainnet:core"],
      );
      assert.deepEqual(posted, [
        "Reset `preview/gh-99-pr-7` to its parent on mainnet and redeployed Core. If the migration step failed in the build log, fix the migration first.",
      ]);
      assert.deepEqual(reactions, ["eyes", "rocket"]);
    });
  }

  it("sends each command to its own runner", async () => {
    for (const [commentBody, apps, reply] of [
      ["/deploy --reset-db", ["web", "core", "cmo"], "deployed the previews"],
      ["/reset-db", ["core"], "redeployed Core"],
    ]) {
      const { options, posted, created, neonCalls } = job(commentBody);
      await runResetDbJobComment(options);
      assert.equal(createCalls(neonCalls).length, 1, commentBody);
      assert.deepEqual(
        created.map((input) => input.target.app),
        apps,
        commentBody,
      );
      assert.match(posted[0], new RegExp(`and ${reply}\\.`), commentBody);
    }
    // Without the flag on the first line, `/deploy` is a plain deploy.
    const plain = job("/deploy\nno --reset-db this time");
    assert.equal((await runResetDbJobComment(plain.options)).kind, "deploy");
    assert.deepEqual(plain.neonCalls, []);
  });

  for (const commentBody of [
    "/deploy --reset-db",
    "/reset-db",
    `/deploy --reset-db ${FORK_HEAD_SHA}`,
    `/reset-db ${FORK_HEAD_SHA}`,
  ]) {
    it(`touches nothing on a fork pull request for \`${commentBody}\``, async () => {
      const { options, posted, reactions, created, neonCalls } = job(
        commentBody,
        { readPullRequest: async () => FORK_PULL },
      );
      assert.deepEqual(await runResetDbJobComment(options), { kind: "fork" });
      assert.equal(posted.length, 1);
      assert.match(posted[0], /only available for branches in this repository/);
      assert.deepEqual(neonCalls, []);
      assert.deepEqual(created, []);
      assert.deepEqual(reactions, []);
    });
  }

  it("refuses a SHA that is not the head commit on a same-repository pull request", async () => {
    for (const commentBody of [
      `/deploy --reset-db ${"b".repeat(40)}`,
      `/reset-db ${"b".repeat(40)}`,
    ]) {
      const { options, posted, created, neonCalls } = job(commentBody);
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "sha-mismatch", commentBody);
      assert.match(posted[0], /is not this pull request's head commit/);
      assert.deepEqual(neonCalls, []);
      assert.deepEqual(created, []);
    }
  });

  it("answers usage and touches nothing for an unknown word, a second SHA or a flag it does not take", async () => {
    for (const [commentBody, usage] of [
      ["/reset-db --force", resetUsageMessage()],
      ["/reset-db staging", resetUsageMessage()],
      ["/reset-db mainnet please", resetUsageMessage()],
      [`/reset-db ${FORK_HEAD_SHA} ${"b".repeat(40)}`, resetUsageMessage()],
      ["/deploy staging --reset-db", usageMessage()],
      ["/deploy --reset-db --force", usageMessage()],
      ["/deploy mainnet please --reset-db", usageMessage()],
      [`/deploy --reset-db ${FORK_HEAD_SHA} ${"b".repeat(40)}`, usageMessage()],
    ]) {
      const { options, posted, reactions, created, neonCalls } =
        job(commentBody);
      const result = await runResetDbJobComment(options);
      assert.equal(result.kind, "usage", commentBody);
      assert.deepEqual(posted, [usage], commentBody);
      assert.deepEqual(reactions, [], commentBody);
      assert.deepEqual(created, [], commentBody);
      assert.deepEqual(neonCalls, [], commentBody);
    }
  });

  it("stays silent when the command is not the first token", async () => {
    for (const commentBody of [
      "please /reset-db",
      "/reset-db-mainnet",
      "/reset-dbx",
      "",
      "please\n/reset-db",
    ]) {
      const { options, posted, reactions, created, neonCalls } =
        job(commentBody);
      assert.deepEqual(await runResetDbJobComment(options), { kind: "ignore" });
      assert.deepEqual(posted, [], commentBody);
      assert.deepEqual(reactions, [], commentBody);
      assert.deepEqual(created, [], commentBody);
      assert.deepEqual(neonCalls, [], commentBody);
    }
  });

  it("refuses a commenter without write access, as before", async () => {
    for (const commentBody of [
      "/reset-db",
      "/reset-db staging",
      "/deploy --reset-db",
      "/deploy staging --reset-db",
    ]) {
      for (const permission of ["read", "triage", "none"]) {
        const { options, posted, reactions, created, neonCalls } = job(
          commentBody,
          { readPermission: async () => permission },
        );
        assert.deepEqual(await runResetDbJobComment(options), {
          kind: "denied",
        });
        assert.deepEqual(posted, [
          "Only people with write access to this repository can reset preview databases.",
        ]);
        assert.deepEqual(reactions, []);
        assert.deepEqual(created, []);
        assert.deepEqual(neonCalls, []);
      }
    }
  });

  it("names the commands without a Network word in a failed reset", async () => {
    for (const [commentBody, subject, retry] of [
      ["/reset-db", "`/reset-db`", "`/reset-db`"],
      ["/deploy --reset-db", "Preview deploy", "`/deploy --reset-db`"],
    ]) {
      const { options, posted, created } = job(commentBody, {
        neon: { createStatus: { "prj-mainnet": 409 } },
      });
      await assert.rejects(() => runResetDbJobComment(options));
      assert.deepEqual(created, []);
      assert.deepEqual(posted, [
        `${subject} failed: mainnet: creating the new copy failed: Neon answered 409: create failed 409. \`preview/gh-99-pr-7\` on mainnet keeps its data. Nothing was reset. Comment ${retry} once the cause is fixed.`,
      ]);
      assertPrintedCommandsRun(posted[0]);
    }
  });

  it("names the commands without a Network word when the branch is missing or the swap may not have finished", async () => {
    const missing = job("/reset-db", { neon: { branches: {} } });
    await assert.rejects(() => runResetDbJobComment(missing.options));
    assert.match(missing.posted[0], /Comment \/deploy to create it\. Nothing/);
    assert.doesNotMatch(missing.posted[0], /with the network/);

    for (const [commentBody, retry] of [
      ["/reset-db", "`/reset-db`"],
      ["/deploy --reset-db", "`/deploy --reset-db`"],
    ]) {
      const { options, posted } = job(commentBody, {
        neon: { deleteStatus: { "prj-mainnet": 500 } },
      });
      await assert.rejects(() => runResetDbJobComment(options));
      assert.ok(
        posted[0].endsWith(
          `may have no database until the swap finishes. Comment ${retry} to try again.`,
        ),
        posted[0],
      );
      assertPrintedCommandsRun(posted[0]);
    }
  });

  it("names `/deploy` after a reset whose redeploy failed", async () => {
    for (const [commentBody, failedApp, next] of [
      [
        "/reset-db",
        "core",
        "If the migration step failed in the build log, fix the migration first. Then comment `/deploy` to run the migrations.",
      ],
      [
        "/deploy --reset-db",
        "core",
        "If the migration step failed in the build log, fix the migration first. Then comment `/deploy` to run the migrations.",
      ],
      [
        "/deploy --reset-db",
        "web",
        "Core ran the migrations. Comment `/deploy` to deploy again.",
      ],
    ]) {
      const { options, posted } = job(commentBody, {
        createDeployment: async (input) => ({
          id: `dpl_${input.target.name}`,
          readyState: input.target.app === failedApp ? "ERROR" : "READY",
        }),
      });
      await assert.rejects(() => runResetDbJobComment(options));
      assert.equal(posted.length, 1);
      assert.ok(posted[0].endsWith(` (ERROR). ${next}`), posted[0]);
      assertPrintedCommandsRun(posted[0]);
    }
  });

  it("shows the commands without a Network word in the help", () => {
    const help = resetUsageMessage();
    assert.match(help, /^Usage: `\/reset-db`/);
    for (const example of Object.values(RESET_DB_EXAMPLES)) {
      assert.ok(help.includes(`\`${example}\``), example);
    }
    assert.match(help, /`mainnet` and `all` are still accepted/);
    assert.doesNotMatch(help, /`\/reset-db (mainnet|all)`/);
    assert.match(help, /old Preprod is frozen/);
    const deployHelp = usageMessage();
    assert.ok(deployHelp.includes(`\`${DEPLOY_EXAMPLES.reset}\``));
    assertPrintedCommandsRun(help);
  });
});
