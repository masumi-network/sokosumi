import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { AuthManager } from "../../src/auth/auth-manager.js";
import { type CliDependencies, runCli } from "../../src/cli/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

interface Call {
  method: string;
  url: string;
  body: unknown;
}

const API = ["--api-url", "https://fixture.invalid"];

function fixture(response: unknown = { data: {} }) {
  const output: string[] = [];
  const calls: Call[] = [];
  const deps: CliDependencies = {
    env: { SOKOSUMI_AUTH_TOKEN: "fixture-token" },
    authManager: new AuthManager({
      credentialStore: { read: () => null, write() {}, clear() {} },
      apiKeyStore: { read: () => null, write() {}, clear() {} },
    }),
    stdout: { write: (value) => output.push(value) },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("Authorization"), "Bearer fixture-token");
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        body:
          init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return Response.json(response);
    },
  );
  return { deps, output, calls };
}

test("cmo-review queue passes pagination and filter query parameters", async () => {
  const body = {
    data: {
      totalPending: 12,
      nextCursor: "post-2",
      projects: [{ id: "proj-1", businessName: "CMO.xyz", pendingCount: 12 }],
      items: [
        {
          id: "post-1",
          text: "Ready to post",
          firstComment: "Link in reply",
        },
      ],
    },
  };
  const f = fixture(body);
  await runCli(
    [
      ...API,
      "cmo-review",
      "queue",
      "--query",
      "projectId=proj-1",
      "--query",
      "provider=x",
      "--query",
      "limit=10",
      "--query",
      "cursor=post-0",
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls, [
    {
      method: "GET",
      url: "https://fixture.invalid/v1/admin/cmo-review/queue?projectId=proj-1&provider=x&limit=10&cursor=post-0",
      body: undefined,
    },
  ]);
  assert.deepEqual(JSON.parse(f.output.join("")), body);
});

test("cmo-review approve sends no body by default and an optional reason", async () => {
  const body = {
    data: { postId: "post-1", status: "SCHEDULED", reviewerName: "Alexa" },
  };
  const f = fixture(body);
  await runCli([...API, "cmo-review", "approve", "post-1", "--json"], f.deps);
  assert.deepEqual(f.calls, [
    {
      method: "POST",
      url: "https://fixture.invalid/v1/admin/cmo-review/post-1/approve",
      body: undefined,
    },
  ]);
  assert.deepEqual(JSON.parse(f.output.join("")), body);

  await runCli(
    [
      ...API,
      "cmo-review",
      "approve",
      "post-1",
      "--input-json",
      '{"reason":"Checked the customer rules"}',
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls[1], {
    method: "POST",
    url: "https://fixture.invalid/v1/admin/cmo-review/post-1/approve",
    body: { reason: "Checked the customer rules" },
  });
});

test("cmo-review rewrite sends text and firstComment edits", async () => {
  const body = {
    data: {
      postId: "post-1",
      text: "Updated copy",
      firstComment: "First reply",
      status: "SCHEDULED",
      reviewerName: "Alexa",
    },
  };
  const f = fixture(body);
  await runCli(
    [
      ...API,
      "cmo-review",
      "rewrite",
      "post-1",
      "--input-json",
      '{"text":"Updated copy","firstComment":"First reply"}',
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls, [
    {
      method: "POST",
      url: "https://fixture.invalid/v1/admin/cmo-review/post-1/rewrite",
      body: { text: "Updated copy", firstComment: "First reply" },
    },
  ]);
  assert.deepEqual(JSON.parse(f.output.join("")), body);
});

test("cmo-review rewrite supports clearing firstComment without resending text", async () => {
  const f = fixture({
    data: { postId: "post-1", text: "Existing copy", firstComment: null },
  });
  await runCli(
    [
      ...API,
      "cmo-review",
      "rewrite",
      "post-1",
      "--input-json",
      '{"firstComment":null}',
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls, [
    {
      method: "POST",
      url: "https://fixture.invalid/v1/admin/cmo-review/post-1/rewrite",
      body: { firstComment: null },
    },
  ]);
});

test("cmo-review regenerate forwards target and note", async () => {
  const f = fixture({
    data: { postId: "post-1", regenerateStatus: "PENDING" },
  });
  await runCli(
    [
      ...API,
      "cmo-review",
      "regenerate",
      "post-1",
      "--input-json",
      '{"target":"visual","note":"Sharper product frame"}',
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls, [
    {
      method: "POST",
      url: "https://fixture.invalid/v1/admin/cmo-review/post-1/regenerate",
      body: { target: "visual", note: "Sharper product frame" },
    },
  ]);
});

test("cmo-review respace forwards apply and project", async () => {
  const f = fixture({ data: { checked: 0, moves: [] } });
  await runCli(
    [
      ...API,
      "cmo-review",
      "respace",
      "--input-json",
      '{"apply":true,"projectId":"proj-1"}',
      "--json",
    ],
    f.deps,
  );
  assert.deepEqual(f.calls, [
    {
      method: "POST",
      url: "https://fixture.invalid/v1/admin/cmo-review/respace",
      body: { apply: true, projectId: "proj-1" },
    },
  ]);
});

test("help cmo-review prints all subcommands", async () => {
  const f = fixture();
  await runCli(["help", "cmo-review"], f.deps);
  const text = f.output.join("");
  for (const subcommand of [
    "cmo-review queue",
    "cmo-review approve",
    "cmo-review rewrite",
    "cmo-review regenerate",
    "cmo-review respace",
  ]) {
    assert.match(text, new RegExp(subcommand));
  }
});
