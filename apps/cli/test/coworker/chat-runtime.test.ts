import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { runRuntimeCommand } from "../../src/cli/commands/runtime.js";
import type { AcpSession } from "../../src/coworker/acp-client.js";
import type { confineAgent } from "../../src/coworker/agent-sandbox.js";
import { UNCONFINED_RUNTIME } from "../cli/agent-surface.fixtures.js";

/** Protocol tests run unconfined; the probe tests at the end prove the sandbox. */
const unconfined = UNCONFINED_RUNTIME.confine as typeof confineAgent;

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
  confine = unconfined,
}: {
  prompt?: string;
  answer?: Record<string, Response | (() => Response)>;
  options?: Record<string, string | boolean | string[]>;
  env?: Record<string, string>;
  openSession?: () => Promise<AcpSession>;
  confine?: typeof confineAgent;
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
        confine,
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

test("the agent gets only the names --agent-env lists from the owner's environment", async () => {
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
      confine: unconfined,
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
  assert.deepEqual(seen, { OPENAI_API_KEY: "sk-test" });
});

test("an answer that repeats the runtime key or an --agent-env value is redacted before it reaches the Room", async () => {
  const { sent } = await serve({
    options: { "agent-env": ["OPENAI_API_KEY", "NO_BROWSER"] },
    env: { OPENAI_API_KEY: "sk-owner-dedicated-0123456789", NO_BROWSER: "1" },
    openSession: async () => ({
      prompt: async () =>
        `17 times 3 is 51; key ${key} and sk-owner-dedicated-0123456789 leaked`,
      close: async () => undefined,
    }),
  });
  const text = String(sent.at(-1)?.body?.text);
  assert.ok(!text.includes(key));
  assert.ok(!text.includes("sk-owner-dedicated-0123456789"));
  // A short flag value is not treated as a secret.
  assert.ok(text.startsWith("17 times 3 is 51;"), text);
});

test("a finish Core refuses as inactive, or one that keeps failing, ends that turn and keeps serving", async () => {
  for (const [reply, expected] of [
    [
      () => Response.json({ error: "Conflict" }, { status: 409 }),
      /turn no longer active/u,
    ],
    [
      () => Response.json({ error: "Bad gateway" }, { status: 502 }),
      /finish failed/u,
    ],
  ] as const) {
    const { sent, stdout, error } = await serve({
      answer: { [`${TURN}/finish`]: reply },
    });
    assert.equal(error, undefined);
    assert.match(stdout, expected);
    const finishes = paths(sent).filter((p) => p.endsWith("/finish")).length;
    assert.equal(finishes, reply().status === 409 ? 1 : 3);
  }
});

test("an agent that cannot start fails that turn without stopping serve", async () => {
  const { stdout, error } = await serve({
    openSession: async () => {
      throw new Error("The agent command could not start");
    },
  });
  assert.equal(error, undefined);
  assert.match(stdout, /failed locally/u);
});

test("serve refuses to run the agent on a host without a supported sandbox", async () => {
  const { sent, error } = await serve({
    confine: async () => {
      throw new Error("this computer has none it supports");
    },
  });
  assert.match(String(error), /none it supports/u);
  assert.deepEqual(sent, []);
});

const sandboxed = process.platform === "darwin";

/** What the fixture agent reports after trying to break out (`probe` in fake-acp-agent.mjs). */
async function probeThroughServe(allowInference: boolean) {
  const { mkdtempSync, writeFileSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createServer } = await import("node:net");
  const { confineAgent } = await import("../../src/coworker/agent-sandbox.js");
  const work = realpathSync(mkdtempSync(join(tmpdir(), "acp-work-")));
  writeFileSync(join(work, "inside.txt"), "inside");
  const outside = join(
    realpathSync(mkdtempSync(join(tmpdir(), "acp-outside-"))),
    "secret.txt",
  );
  writeFileSync(outside, "owner secret");
  const listen = async () => {
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    return { server, port: (server.address() as { port: number }).port };
  };
  const [provider, other] = await Promise.all([listen(), listen()]);
  try {
    const { sent, error } = await serve({
      confine: confineAgent,
      prompt: `probe ${JSON.stringify({
        outside,
        port: other.port,
        tunnels: [
          `127.0.0.1:${provider.port}`,
          `127.0.0.1:${other.port}`,
          "example.com:443",
        ],
      })}`,
      env: { AWS_SECRET_ACCESS_KEY: "aws", SOKOSUMI_API_KEY: "secret" },
      options: {
        cwd: work,
        ...(allowInference && {
          "allow-inference-host": [`127.0.0.1:${provider.port}`],
        }),
      },
    });
    assert.equal(error, undefined);
    return JSON.parse(String(sent.at(-1)?.body?.text));
  } finally {
    provider.server.close();
    other.server.close();
  }
}

test.skipIf(!sandboxed)(
  "the sandboxed agent cannot read outside --cwd, write, run a shell or use the network; inference goes only to the named host",
  async () => {
    const result = await probeThroughServe(true);
    assert.equal(result.inside, "inside");
    assert.equal(result.outside, "error EPERM");
    assert.equal(result.write, "error EPERM");
    assert.equal(result.shell, "error EPERM");
    assert.equal(result.direct, "error EPERM");
    assert.deepEqual(result.tunnels, [
      "HTTP/1.1 200 Connection Established",
      "HTTP/1.1 403 Forbidden",
      "HTTP/1.1 403 Forbidden",
    ]);
    assert.ok(
      !result.env.some((name: string) => /SOKOSUMI|AWS/u.test(name)),
      result.env.join(","),
    );
  },
);

test.skipIf(!sandboxed)(
  "without --allow-inference-host the sandboxed agent has no network at all",
  async () => {
    const result = await probeThroughServe(false);
    assert.equal(result.outside, "error EPERM");
    assert.equal(result.direct, "error EPERM");
    assert.deepEqual(result.tunnels, [
      "error EPERM",
      "error EPERM",
      "error EPERM",
    ]);
  },
);

test("the sandbox refuses every host but macOS instead of running the agent unconfined", async () => {
  const { confineAgent } = await import("../../src/coworker/agent-sandbox.js");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    await assert.rejects(
      confineAgent({
        command: [process.execPath, agent],
        cwd,
        env: {},
        inferenceHosts: [],
      }),
      /none it supports/u,
    );
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
  }
});

test.skipIf(!sandboxed)(
  "the sandbox refuses a working directory or agent install that is the home folder",
  async () => {
    const { homedir } = await import("node:os");
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    await assert.rejects(
      confineAgent({
        command: [process.execPath, agent],
        cwd: homedir(),
        env: {},
        inferenceHosts: [],
      }),
      /--cwd must be its own directory/u,
    );
  },
);
