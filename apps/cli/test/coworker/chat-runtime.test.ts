import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { runRuntimeCommand } from "../../src/cli/commands/runtime.js";
import type { AcpSession } from "../../src/coworker/acp-client.js";

const key = "coworker_chat_runtime_secret";
const agent = fileURLToPath(
  new URL("../fixtures/fake-acp-agent.mjs", import.meta.url),
);
const cwd = fileURLToPath(new URL("../fixtures", import.meta.url));
const MENTION = "01a20919-0000-7000-8000-0000000000c1";
const TURN = `/v1/coworkers/me/chat-runtime/turns/${MENTION}`;

interface Sent {
  method: string;
  path: string;
  network: string | null;
  body: Record<string, unknown> | null;
}

/** Runs `runtime serve --once` against a scripted Core; `answer` overrides a path's reply. */
async function serve({
  prompt = "Hello",
  answer = {},
  options = {},
  env = {},
  openSession,
}: {
  prompt?: string;
  answer?: Record<string, Response | (() => Response)>;
  options?: Record<string, string | boolean | string[]>;
  env?: Record<string, string>;
  openSession?: () => Promise<AcpSession>;
}) {
  const sent: Sent[] = [];
  let stdout = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      network: new Headers(init?.headers).get("x-sokosumi-network"),
      body,
    });
    const custom = answer[url.pathname];
    if (custom) return typeof custom === "function" ? custom() : custom;
    if (url.pathname === "/v1/coworkers/me/chat-runtime")
      return Response.json({
        data: {
          coworker: { id: "cw-1", name: "Codex" },
          room: { id: "room-1", name: "Pilot" },
          network: "mainnet",
        },
      });
    if (url.pathname.endsWith("/claim"))
      return Response.json({
        data: { turn: { mentionId: MENTION, fence: 2, leaseMs: 30_000 } },
      });
    if (url.pathname === `${TURN}/start`)
      return Response.json({ data: { prompt, leaseMs: 30_000 } });
    return Response.json({ data: { replyId: null } });
  };
  let error: Error | undefined;
  try {
    await runRuntimeCommand({
      positionals: ["runtime", "serve"],
      options: {
        "coworker-id": "cw-1",
        "api-key-stdin": true,
        acp: `"${process.execPath}" "${agent}"`,
        cwd,
        once: true,
        ...options,
      },
      stdout: {
        write(chunk: string) {
          stdout += chunk;
          return true;
        },
      },
      readStdin: () => key,
      dependencies: {
        fetchImpl,
        env: { PATH: process.env.PATH, ...env },
        ...(openSession && { openSession }),
      },
    });
  } catch (caught) {
    error = caught as Error;
  }
  return { sent, stdout, error };
}

const paths = (sent: Sent[]) => sent.map((s) => `${s.method} ${s.path}`);

test("serve answers one turn through the ACP agent, denying its permission request", async () => {
  const { sent, stdout, error } = await serve({});
  assert.equal(error, undefined);
  assert.deepEqual(paths(sent), [
    "GET /v1/coworkers/me/chat-runtime",
    "POST /v1/coworkers/me/chat-runtime/claim",
    `POST ${TURN}/start`,
    `POST ${TURN}/finish`,
  ]);
  const finish = sent.at(-1)?.body;
  assert.equal(finish?.text, "echo: Hello (deny)");
  assert.equal(finish?.fence, 2);
  assert.match(stdout, /Turn .*: answered\./u);
  assert.ok(!stdout.includes(key));
  // No SOKOSUMI_NETWORK: Core reads no header as Mainnet.
  assert.ok(sent.every((s) => s.network === null));
});

test("serve names the Network SOKOSUMI_NETWORK names on every request", async () => {
  const { sent, error } = await serve({ env: { SOKOSUMI_NETWORK: "preprod" } });
  assert.equal(error, undefined);
  assert.ok(sent.every((s) => s.network === "preprod"));
});

test("a refused start never prompts and never retries the start", async () => {
  let prompted = false;
  const { sent, stdout } = await serve({
    answer: {
      [`${TURN}/start`]: () =>
        Response.json({ error: "Conflict" }, { status: 409 }),
    },
    openSession: async () => ({
      async prompt() {
        prompted = true;
        return "no";
      },
      async close() {},
    }),
  });
  assert.equal(prompted, false);
  assert.equal(paths(sent).filter((p) => p.endsWith("/start")).length, 1);
  assert.ok(!paths(sent).some((p) => p.endsWith("/finish")));
  assert.match(stdout, /start refused/u);
});

test("a lost start answer is not retried: the turn is dropped for Core to settle", async () => {
  let prompted = false;
  const { sent, stdout } = await serve({
    answer: {
      [`${TURN}/start`]: () => {
        throw new TypeError("fetch failed");
      },
    },
    openSession: async () => ({
      async prompt() {
        prompted = true;
        return "no";
      },
      async close() {},
    }),
  });
  assert.equal(prompted, false);
  assert.equal(paths(sent).filter((p) => p.endsWith("/start")).length, 1);
  assert.match(stdout, /start refused/u);
});

test("an agent that dies mid-turn finishes the turn with an error, not an answer", async () => {
  const { sent, error } = await serve({ prompt: "crash now" });
  assert.equal(error, undefined);
  const finish = sent.at(-1);
  assert.equal(finish?.path, `${TURN}/finish`);
  assert.equal(finish?.body?.text, undefined);
  assert.equal(finish?.body?.error, "The agent failed before it answered");
});

test("a turn the agent ends on a denied action finishes with that reason", async () => {
  const { sent } = await serve({ prompt: "codex-deny: touch a file" });
  assert.equal(
    sent.at(-1)?.body?.error,
    "The agent asked to run a command or change files, which is off for this Coworker",
  );
});

test("a refused key stops serve", async () => {
  const { sent, error } = await serve({
    answer: {
      "/v1/coworkers/me/chat-runtime/claim": () =>
        Response.json({ error: "Forbidden" }, { status: 403 }),
    },
  });
  assert.match(String(error), /403/u);
  assert.ok(!String(error).includes(key));
  assert.equal(paths(sent).length, 2);
});

test("serve refuses unsafe setups before it reads a key or reaches Core", async () => {
  for (const [options, env, message] of [
    [{ preprod: true }, {}, /SOKOSUMI_NETWORK=preprod, not --preprod/u],
    [
      { "api-url": "https://api.preprod.sokosumi.com" },
      {},
      /old Preprod host is frozen/u,
    ],
    [
      { "api-url": "http://example.com" },
      {},
      /https, or http on this computer/u,
    ],
    [
      { "agent-env": ["SOKOSUMI_API_KEY"] },
      {},
      /cannot pass a SOKOSUMI_\* variable/u,
    ],
    [{ cwd: "/does/not/exist" }, {}, /existing directory/u],
    [{}, { SOKOSUMI_NETWORK: "bogus" }, /mainnet or preprod/u],
  ] as const) {
    const { sent, error } = await serve({
      options: options as Record<string, string | boolean | string[]>,
      env,
    });
    assert.match(String(error), message);
    assert.deepEqual(sent, []);
  }
});

test("the agent gets only the OS variables and the names --agent-env lists", async () => {
  let seen: NodeJS.ProcessEnv | undefined;
  const { openAcpSession } = await import("../../src/coworker/acp-client.js");
  await runRuntimeCommand({
    positionals: ["runtime", "serve"],
    options: {
      "coworker-id": "cw-1",
      "api-key-stdin": true,
      acp: "agent",
      cwd,
      once: true,
      "agent-env": "OPENAI_API_KEY",
    },
    stdout: { write: () => true },
    readStdin: () => key,
    dependencies: {
      env: {
        PATH: "/bin",
        OPENAI_API_KEY: "sk-test",
        SOKOSUMI_API_KEY: "secret",
        AWS_SECRET_ACCESS_KEY: "aws",
      },
      fetchImpl: async (input) =>
        Response.json(
          String(input).endsWith("/chat-runtime")
            ? { data: { coworker: { id: "cw-1" }, room: { id: "room-1" } } }
            : String(input).endsWith("/claim")
              ? {
                  data: {
                    turn: { mentionId: MENTION, fence: 1, leaseMs: 30_000 },
                  },
                }
              : { data: { prompt: "p", leaseMs: 30_000, replyId: null } },
        ),
      openSession: async (options) => {
        seen = options.env;
        assert.equal(typeof openAcpSession, "function");
        return { prompt: async () => "ok", close: async () => {} };
      },
    },
  });
  assert.deepEqual(seen, { PATH: "/bin", OPENAI_API_KEY: "sk-test" });
});
