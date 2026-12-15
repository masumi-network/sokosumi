import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { AuthManager } from "../../src/auth/auth-manager.js";
import { parseMaxCredits } from "../../src/cli/commands/x402-hire.js";
import { runCli } from "../../src/cli/index.js";

interface SentRequest {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}

const HIRE = {
  data: {
    job: { id: "job-1", agentId: "agent-1", status: "COMPLETED" },
    quotedCredits: 0.7,
    chargedCredits: 0.7,
    httpStatus: 200,
    contentType: "application/json",
    result: '{"results":[]}',
  },
};

afterEach(() => vi.restoreAllMocks());

/** Runs the CLI against a mocked Core and returns what it sent and printed. */
async function run(
  argv: string[],
  respond: () => Response = () => Response.json(HIRE, { status: 201 }),
): Promise<{ sent: SentRequest[]; output: string; error?: Error }> {
  const sent: SentRequest[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return respond();
    },
  );
  const output: string[] = [];
  try {
    await runCli(argv, {
      env: { SOKOSUMI_AUTH_TOKEN: "fixture-token" },
      authManager: new AuthManager({
        credentialStore: { read: () => null, write() {}, clear() {} },
        apiKeyStore: { read: () => null, write() {}, clear() {} },
      }),
      stdout: { write: (value: string) => output.push(value) },
      readStdin: () => "coworker_fixture_key",
    });
  } catch (error) {
    return { sent, output: output.join(""), error: error as Error };
  }
  return { sent, output: output.join("") };
}

const AGENT_HIRE = [
  "--api-url",
  "https://core.fixture.invalid",
  "agents",
  "x402-hire",
  "agent-1",
  "--resource",
  "https://api.exa.ai/search",
];

test("parseMaxCredits takes a positive credit amount, fractions too", () => {
  assert.equal(parseMaxCredits("20"), 20);
  assert.equal(parseMaxCredits("0.5"), 0.5);
  for (const bad of [undefined, "", "0", "-1", "abc", "1e3", "Infinity"])
    assert.throws(() => parseMaxCredits(bad), /--max-credits is required/);
});

test("agents x402-hire posts Core's x402 job body and prints the result", async () => {
  const { sent, output, error } = await run([
    ...AGENT_HIRE,
    "--method",
    "post",
    "--input-json",
    '{"query":"x402","numResults":3}',
    "--max-credits",
    "20",
    "--name",
    "Search",
    "--json",
  ]);

  assert.equal(error, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.method, "POST");
  assert.equal(
    sent[0]?.url,
    "https://core.fixture.invalid/v1/agents/agent-1/x402-jobs",
  );
  const key = sent[0]?.body?.idempotencyKey;
  assert.match(String(key), /^[0-9a-f-]{36}$/);
  assert.deepEqual(sent[0]?.body, {
    resource: "https://api.exa.ai/search",
    method: "POST",
    body: { query: "x402", numResults: 3 },
    maxCredits: 20,
    idempotencyKey: key,
    name: "Search",
  });
  const printed = JSON.parse(output);
  assert.equal(printed.job.id, "job-1");
  assert.equal(printed.chargedCredits, 0.7);
  assert.equal(printed.result, '{"results":[]}');
  assert.equal(printed.idempotencyKey, key);
});

test("agents x402-hire reuses a given idempotency key", async () => {
  const { sent, output } = await run([
    ...AGENT_HIRE,
    "--max-credits",
    "2",
    "--idempotency-key",
    "retry-1",
  ]);

  assert.equal(sent[0]?.body?.idempotencyKey, "retry-1");
  assert.match(output, /charged credits: 0\.7/);
  assert.match(output, /idempotency key: retry-1/);
});

test("agents x402-hire refuses to call Core without --max-credits", async () => {
  const { sent, error } = await run(AGENT_HIRE);

  assert.match(String(error?.message), /--max-credits is required/);
  assert.deepEqual(sent, []);
});

test("a failed hire names the idempotency key to retry with", async () => {
  const { sent, error } = await run([...AGENT_HIRE, "--max-credits", "2"], () =>
    Response.json({ message: "upstream timeout" }, { status: 502 }),
  );

  const key = String(sent[0]?.body?.idempotencyKey);
  assert.ok(error?.message.includes(`--idempotency-key ${key}`));
});

test("agents x402-hire prints the key before Core answers, so an interrupted hire can be retried", async () => {
  const stderr: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((value) => {
    stderr.push(String(value));
    return true;
  });
  let printedBeforeCall = false;
  const { error } = await run(
    [...AGENT_HIRE, "--max-credits", "2", "--idempotency-key", "key-early"],
    () => {
      printedBeforeCall = stderr.join("").includes("key-early");
      return Response.json(HIRE, { status: 201 });
    },
  );
  assert.equal(error, undefined);
  assert.equal(printedBeforeCall, true);
});

test("agents x402-hire charges the Project given with --project-id", async () => {
  const projectId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const { sent, error } = await run([
    ...AGENT_HIRE,
    "--max-credits",
    "2",
    "--project-id",
    projectId,
  ]);
  assert.equal(error, undefined);
  assert.equal(sent[0]?.body?.projectId, projectId);
  const refused = await run([
    ...AGENT_HIRE,
    "--max-credits",
    "2",
    "--workspace-id",
    "ws-1",
  ]);
  assert.match(refused.error?.message ?? "", /does not accept --workspace-id/);
  assert.equal(refused.sent.length, 0);
  const blank = await run([
    ...AGENT_HIRE,
    "--max-credits",
    "2",
    "--project-id",
    "   ",
  ]);
  assert.match(blank.error?.message ?? "", /--project-id needs a Project ID/);
  assert.equal(blank.sent.length, 0);
});

test("a reused-key 409 does not advise a retry with the same key", async () => {
  const { error } = await run(
    [...AGENT_HIRE, "--max-credits", "2", "--idempotency-key", "key-used"],
    () =>
      Response.json(
        { message: "Use a new key.", kind: "x402_job_key_reused" },
        { status: 409 },
      ),
  );
  assert.ok(error);
  assert.doesNotMatch(error.message, /Retry with --idempotency-key/);

  const busy = await run(
    [...AGENT_HIRE, "--max-credits", "2", "--idempotency-key", "key-busy"],
    () =>
      Response.json(
        { message: "Please retry.", kind: "concurrency_conflict" },
        { status: 409 },
      ),
  );
  assert.match(busy.error?.message ?? "", /--idempotency-key key-busy/);
});

test("runtime x402-hire posts the agent id to the Task's x402 jobs as the Coworker", async () => {
  const { sent, error } = await run([
    "runtime",
    "x402-hire",
    "task-1",
    "--coworker-id",
    "cw-1",
    "--api-key-stdin",
    "--agent-id",
    "agent-1",
    "--resource",
    "https://api.exa.ai/search",
    "--max-credits",
    "2",
  ]);

  assert.equal(error, undefined);
  assert.equal(
    sent[0]?.url,
    "https://api.preprod.sokosumi.com/v1/tasks/task-1/x402-jobs",
  );
  assert.equal(sent[0]?.body?.agentId, "agent-1");
  assert.equal(sent[0]?.body?.maxCredits, 2);
});
