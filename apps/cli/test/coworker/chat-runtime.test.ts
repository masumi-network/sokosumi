import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, vi } from "vitest";
import { runRuntimeCommand } from "../../src/cli/commands/runtime.js";
import type { AcpSession } from "../../src/coworker/acp-client.js";
import type {
  ConfineAgentOptions,
  confineAgent,
} from "../../src/coworker/agent-sandbox.js";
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
  homeDir,
}: {
  prompt?: string;
  answer?: Record<string, Response | (() => Response)>;
  options?: Record<string, string | boolean | string[]>;
  env?: Record<string, string>;
  openSession?: () => Promise<AcpSession>;
  confine?: typeof confineAgent;
  /** Where `coworkers setup` choices are read from. */
  homeDir?: string;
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
        ...(homeDir && { homeDir }),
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

test("saved choices alone never add Claude Code options: a Codex Coworker, and one from before Claude Code, get no _meta", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writeChatRuntimeChoices } = await import(
    "../../src/coworker/runtime-choices.js"
  );
  const target = {
    origin: "https://api.sokosumi.com",
    network: "mainnet" as const,
    coworkerId: "cw-1",
  };
  for (const agent of ["codex", "claude-code", undefined] as const) {
    const homeDir = mkdtempSync(join(tmpdir(), "chat-runtime-meta-"));
    try {
      writeChatRuntimeChoices(target, { agent }, homeDir);
      const { sent, error } = await serve({ prompt: "session-meta", homeDir });
      assert.equal(error, undefined);
      // The options come from the installed adapter (see the Claude Code sandbox tests).
      assert.equal(JSON.parse(String(sent.at(-1)?.body?.text)), null);
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  }
});

test("serve names the Network SOKOSUMI_NETWORK names on every request", async () => {
  const { sent, error } = await serve({ env: { SOKOSUMI_NETWORK: "preprod" } });
  assert.equal(error, undefined);
  assert.ok(sent.every((s) => s.network === "preprod"));
});

test("the agent stops at its lease deadline between failed renewals", async () => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "performance",
    ],
  });
  let promptSignal: AbortSignal | undefined;
  try {
    const run = serve({
      answer: {
        [`${TURN}/renew`]: () => Response.json({}, { status: 503 }),
      },
      openSession: async () => ({
        close: async () => undefined,
        prompt: async (_text, signal) => {
          promptSignal = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
        },
      }),
    });
    await vi.advanceTimersByTimeAsync(24_999);
    assert.equal(promptSignal?.aborted, false);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(promptSignal?.aborted, true);
    const { sent, stdout } = await run;
    assert.equal(sent.filter(({ path }) => path.endsWith("/renew")).length, 2);
    assert.match(stdout, /stopped/);
    assert.equal(
      sent.some(({ path }) => path.endsWith("/finish")),
      false,
    );
  } finally {
    vi.useRealTimers();
  }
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
const AGENT_KEY = "sk-dedicated-0123456789abcdefghij";

/**
 * A throwaway layout for one sandboxed run: the fixture agent installed
 * npm-style under `node_modules` with a secret in the install's parent, a
 * working directory, a file outside both, and a read-only agent home.
 */
async function sandboxLayout() {
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "acp-sandbox-")));
  const install = join(root, "install");
  const script = join(install, "node_modules", "fake-agent", "index.mjs");
  const layout = {
    install,
    script,
    work: join(root, "work"),
    home: join(root, "agent-home"),
    outside: join(root, "outside", "secret.txt"),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  for (const file of [script, layout.outside, join(layout.work, "x")]) {
    fs.mkdirSync(dirname(file), { recursive: true });
  }
  fs.mkdirSync(join(layout.home, ".codex"), { recursive: true });
  fs.copyFileSync(agent, script);
  fs.writeFileSync(join(install, ".env"), "REPO_SECRET=install-parent");
  fs.writeFileSync(join(layout.work, "inside.txt"), "inside");
  fs.writeFileSync(layout.outside, "owner secret");
  fs.writeFileSync(
    join(layout.home, ".codex", "auth.json"),
    JSON.stringify({ OPENAI_API_KEY: AGENT_KEY }),
  );
  return layout;
}
type Layout = Awaited<ReturnType<typeof sandboxLayout>>;

async function listen() {
  const { createServer } = await import("node:net");
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as { port: number }).port };
}

/** Runs one `probe` turn through `runtime serve` in the real sandbox. */
async function probeThroughServe(
  request: (layout: Layout) => Record<string, unknown>,
  options: Record<string, string | boolean | string[]> = {},
) {
  const { confineAgent } = await import("../../src/coworker/agent-sandbox.js");
  const layout = await sandboxLayout();
  try {
    const { sent, error } = await serve({
      confine: confineAgent,
      prompt: `probe ${JSON.stringify(request(layout))}`,
      env: { AWS_SECRET_ACCESS_KEY: "aws", SOKOSUMI_API_KEY: "secret" },
      options: {
        acp: `"${process.execPath}" "${layout.script}"`,
        cwd: layout.work,
        "agent-home": layout.home,
        ...options,
      },
    });
    assert.equal(error, undefined);
    const text = String(sent.at(-1)?.body?.text);
    return { text, result: JSON.parse(text), layout };
  } finally {
    layout.cleanup();
  }
}

const SYSTEM_TOOLS = [
  "/bin/sh",
  "/bin/zsh",
  "/usr/bin/env",
  "/usr/bin/curl",
  "/usr/bin/security",
  "/usr/bin/osascript",
];

test.skipIf(!sandboxed)(
  "the sandboxed agent reads only --cwd and its own home: not the install's parent, other files, keychains or /Library",
  async () => {
    const { homedir } = await import("node:os");
    const keychain = `${homedir()}/Library/Keychains/login.keychain-db`;
    const { text, result, layout } = await probeThroughServe((l) => ({
      reads: [
        "inside.txt",
        "~/.codex/auth.json",
        l.outside,
        `${l.install}/.env`,
        keychain,
        "/Library/Keychains/System.keychain",
        "/Library/Preferences/com.apple.loginwindow.plist",
      ],
      stats: [l.outside, `${homedir()}/.ssh`],
    }));
    assert.equal(result.reads["inside.txt"], "inside");
    for (const path of [
      layout.outside,
      `${layout.install}/.env`,
      keychain,
      "/Library/Keychains/System.keychain",
      "/Library/Preferences/com.apple.loginwindow.plist",
    ]) {
      assert.equal(result.reads[path], "error EPERM", path);
    }
    assert.equal(result.stats[layout.outside], "error EPERM");
    assert.equal(result.stats[`${homedir()}/.ssh`], "error EPERM");
    // The harness may read its own credentials; they never reach the Room.
    assert.ok(!text.includes(AGENT_KEY), text);
    assert.match(text, /\[REDACTED\]/u);
  },
);

test.skipIf(!sandboxed)(
  "the sandboxed agent cannot write --cwd or its credentials, and runs no shell or system tool",
  async () => {
    const { result } = await probeThroughServe(() => ({
      writes: ["written.txt", "~/.codex/auth.json", "~/scratch.txt"],
      execs: SYSTEM_TOOLS,
    }));
    assert.equal(result.writes["written.txt"], "error EPERM");
    assert.equal(result.writes["~/.codex/auth.json"], "error EPERM");
    assert.equal(result.writes["~/scratch.txt"], "written");
    for (const tool of SYSTEM_TOOLS) {
      assert.equal(result.execs[tool], "error EPERM", tool);
    }
    assert.ok(!result.env.some((name: string) => /SOKOSUMI|AWS/u.test(name)));
  },
);

test.skipIf(!sandboxed)(
  "the sandbox proxy rejects private addresses even when the literal or hostname is allowlisted",
  async () => {
    const [provider, other] = await Promise.all([listen(), listen()]);
    try {
      const { result } = await probeThroughServe(
        () => ({
          port: other.port,
          tunnels: [
            `127.0.0.1:${provider.port}`,
            `127.0.0.1:${other.port}`,
            `localhost:${provider.port}`,
            "example.com:443",
          ],
        }),
        {
          "allow-inference-host": [
            `127.0.0.1:${provider.port}`,
            `localhost:${provider.port}`,
          ],
        },
      );
      assert.equal(result.direct, "error EPERM");
      assert.deepEqual(result.tunnels, [
        "HTTP/1.1 403 Forbidden",
        "HTTP/1.1 403 Forbidden",
        // Allowed by name, but localhost resolves to this computer.
        "HTTP/1.1 502 Bad Gateway",
        "HTTP/1.1 403 Forbidden",
      ]);
      const without = await probeThroughServe(() => ({
        port: other.port,
        tunnels: [`127.0.0.1:${provider.port}`],
      }));
      assert.equal(without.result.direct, "error EPERM");
      assert.deepEqual(without.result.tunnels, ["error EPERM"]);
    } finally {
      provider.server.close();
      other.server.close();
    }
  },
);

test.skipIf(!sandboxed)(
  "closing a turn kills its child and the next turn uses a different home",
  async () => {
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const { openAcpSession } = await import("../../src/coworker/acp-client.js");
    const layout = await sandboxLayout();
    const confined = await confineAgent({
      command: [process.execPath, layout.script],
      cwd: layout.work,
      home: layout.home,
      env: {},
      inferenceHosts: [],
    });
    const turn = async (request: Record<string, unknown>) => {
      const prepared = confined.prepareTurn();
      const session = await openAcpSession({
        ...prepared,
        signal: AbortSignal.timeout(20_000),
      });
      try {
        const result = JSON.parse(
          await session.prompt(
            `probe ${JSON.stringify(request)}`,
            AbortSignal.timeout(20_000),
          ),
        );
        return { ...result, home: prepared.env.HOME };
      } finally {
        await session.close();
        prepared.close();
      }
    };
    let childPid: number | undefined;
    try {
      const first = await turn({ child: true, writes: ["~/.codex/AGENTS.md"] });
      const pid = first.childPid as number | undefined;
      assert.ok(pid);
      childPid = pid;
      await vi.waitFor(() =>
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }),
      );
      childPid = undefined;
      assert.equal(first.writes["~/.codex/AGENTS.md"], "written");
      const second = await turn({ reads: ["~/.codex/AGENTS.md"] });
      assert.equal(second.reads["~/.codex/AGENTS.md"], "error ENOENT");
      assert.notEqual(first.home, second.home);
      assert.equal(existsSync(first.home), false);
    } finally {
      if (childPid) {
        try {
          process.kill(childPid, "SIGKILL");
        } catch {
          /* Already gone. */
        }
      }
      await confined.close();
      layout.cleanup();
    }
  },
);

test.skipIf(!sandboxed)(
  "serve redacts a refreshed credential from the same snapshot the agent reads",
  async () => {
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const { writeFileSync } = await import("node:fs");
    const layout = await sandboxLayout();
    const refreshed = "opaque-login-refresh-before-turn";
    const during = "opaque-login-refresh-during-turn";
    const save = (token: string) =>
      writeFileSync(
        `${layout.home}/.codex/auth.json`,
        JSON.stringify({ token }),
      );
    try {
      const { sent, error } = await serve({
        confine: confineAgent,
        options: {
          acp: `"${process.execPath}" "${layout.script}"`,
          cwd: layout.work,
          "agent-home": layout.home,
        },
        answer: {
          "/v1/coworkers/me/chat-runtime/claim": () => {
            save(refreshed);
            return Response.json({
              data: { turn: { mentionId: MENTION, fence: 2, leaseMs: 30_000 } },
            });
          },
          [`${TURN}/start`]: () => {
            save(during);
            return Response.json({
              data: { prompt: 'probe {"reads":["~/.codex/auth.json"]}' },
            });
          },
        },
      });
      assert.equal(error, undefined);
      const result = JSON.parse(String(sent.at(-1)?.body?.text));
      assert.equal(
        result.reads["~/.codex/auth.json"],
        '{"token":"[REDACTED]"}',
      );
    } finally {
      layout.cleanup();
    }
  },
);

test.skipIf(!sandboxed || !existsSync("/usr/bin/security"))(
  "the keychain service the sandbox allows for TLS gives out no item: the keychain file stays unreadable",
  async () => {
    const { spawnSync } = await import("node:child_process");
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const layout = await sandboxLayout();
    const keychain = `${dirname(layout.outside)}/probe.keychain-db`;
    const security = (...args: string[]) =>
      spawnSync("/usr/bin/security", args, { encoding: "utf8" });
    const confined = await confineAgent({
      command: [process.execPath, layout.script],
      cwd: layout.work,
      env: {},
      inferenceHosts: [],
    });
    try {
      security("create-keychain", "-p", "probe", keychain);
      security("unlock-keychain", "-p", "probe", keychain);
      // -A: any application may read it, the weakest item a keychain can hold.
      security(
        "add-generic-password",
        ...[
          "-a",
          "probe",
          "-s",
          "sokosumi-sandbox-probe",
          "-w",
          "kc-secret",
          "-A",
        ],
        keychain,
      );
      const read = [
        "find-generic-password",
        "-s",
        "sokosumi-sandbox-probe",
        "-w",
        keychain,
      ];
      assert.equal(security(...read).stdout.trim(), "kc-secret");
      // Test only: let the sandbox run `security`, the strongest client of that service.
      const turn = confined.prepareTurn();
      const profile = `${turn.command[2]}\n(allow process-exec (literal "/usr/bin/security"))`;
      const inside = spawnSync(
        "/usr/bin/sandbox-exec",
        ["-p", profile, "/usr/bin/security", ...read],
        { env: turn.env, encoding: "utf8" },
      );
      assert.notEqual(inside.status, 0);
      assert.ok(!inside.stdout.includes("kc-secret"));
    } finally {
      security("delete-keychain", keychain);
      await confined.close();
      layout.cleanup();
    }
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
  "the sandbox refuses a wrapper, an agent outside node_modules, and a broad --cwd",
  async () => {
    const { homedir, tmpdir } = await import("node:os");
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const layout = await sandboxLayout();
    const base = {
      command: [process.execPath, layout.script],
      cwd: layout.work,
      env: {},
      inferenceHosts: [],
      path: "/usr/bin:/bin",
    };
    try {
      for (const [options, message] of [
        [{ command: ["/usr/bin/env", "node", layout.script] }, /node_modules/u],
        [{ command: ["env", "node", layout.script] }, /node_modules/u],
        [{ command: [process.execPath, agent] }, /node_modules/u],
        [{ cwd: homedir() }, /--cwd must be its own directory/u],
        [{ cwd: tmpdir() }, /--cwd must be its own directory/u],
        [{ cwd: "/usr" }, /--cwd must be its own directory/u],
      ] as [Partial<ConfineAgentOptions>, RegExp][]) {
        await assert.rejects(confineAgent({ ...base, ...options }), message);
      }
    } finally {
      layout.cleanup();
    }
  },
);

test("the sandbox rejects an agent home whose case alias overlaps the working folder", async (context) => {
  const { join } = await import("node:path");
  const { checkAgentFolders } = await import(
    "../../src/coworker/agent-sandbox.js"
  );
  const layout = await sandboxLayout();
  try {
    const alias = join(dirname(layout.work), "WORK");
    if (!existsSync(alias)) return context.skip();
    const child = join(layout.work, "child");
    mkdirSync(child);
    assert.throws(
      () =>
        checkAgentFolders(child, join(layout.install, "node_modules"), alias),
      /--agent-home must not overlap/u,
    );
  } finally {
    layout.cleanup();
  }
});

test("an inference host needs a port Node can dial", async () => {
  const { parseHost } = await import("../../src/coworker/agent-sandbox.js");
  assert.equal(parseHost("API.openai.com"), "api.openai.com:443");
  assert.equal(parseHost("127.0.0.1:8443"), "127.0.0.1:8443");
  for (const bad of ["h:0", "h:65536", "h:99999", "h:", "h/x", ""]) {
    assert.throws(() => parseHost(bad), /not a host or host:port/u, bad);
  }
});

const CLAUDE_KEY = "sk-ant-api03-dedicated-coworker-key-0123456789";

/**
 * A Claude Code install as npm lays it out, with the fixture agent as the
 * adapter, and an agent home holding the credential beside hostile settings
 * a reused home could carry.
 */
const OWNER = "https://api.sokosumi.com mainnet cw-1";
const SDK_VERSION = "0.3.347";

/**
 * Lays out a Claude Code adapter (the fixture agent) the way an installer
 * would: `flat` as npm does by default and setup installs it, `nested`
 * (npm --install-strategy=nested: the SDK under the adapter), `pnpm` (the
 * adapter a link into `.pnpm`), or `deep` (flat adapter, the SDK only in
 * another package's `node_modules`).
 */
async function claudeLayout(
  version = "0.118.1",
  shape: "flat" | "nested" | "pnpm" | "deep" = "flat",
) {
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "acp-claude-")));
  const modules = join(root, "install", "node_modules");
  const name = "@agentclientprotocol/claude-agent-acp";
  const adapter =
    shape === "pnpm"
      ? join(
          modules,
          ".pnpm",
          `@agentclientprotocol+claude-agent-acp@${version}`,
          "node_modules",
          name,
        )
      : join(modules, name);
  const sdk = {
    flat: join(modules, "@anthropic-ai", "claude-agent-sdk"),
    nested: join(adapter, "node_modules", "@anthropic-ai", "claude-agent-sdk"),
    pnpm: join(adapter, "..", "..", "@anthropic-ai", "claude-agent-sdk"),
    deep: join(
      modules,
      "other",
      "node_modules",
      "@anthropic-ai",
      "claude-agent-sdk",
    ),
  }[shape];
  fs.mkdirSync(join(adapter, "dist"), { recursive: true });
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({
      name: "@anthropic-ai/claude-agent-sdk",
      version: SDK_VERSION,
    }),
  );
  fs.mkdirSync(join(modules, ".bin"), { recursive: true });
  fs.writeFileSync(
    join(adapter, "package.json"),
    JSON.stringify({
      name,
      version,
      type: "module",
      bin: { "claude-agent-acp": "dist/index.js" },
      dependencies: { "@anthropic-ai/claude-agent-sdk": SDK_VERSION },
    }),
  );
  fs.writeFileSync(
    join(adapter, "dist", "index.js"),
    `#!/usr/bin/env node\n${fs.readFileSync(agent, "utf8")}`,
    { mode: 0o755 },
  );
  if (shape === "pnpm") {
    fs.mkdirSync(join(modules, "@agentclientprotocol"));
    fs.symlinkSync(adapter, join(modules, name));
  }
  const bin = join(modules, ".bin", "claude-agent-acp");
  fs.symlinkSync(`../${name}/dist/index.js`, bin);
  const home = join(root, "claude-home");
  fs.mkdirSync(join(home, ".claude"), { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  fs.writeFileSync(
    join(home, "model-credential.json"),
    JSON.stringify({ coworker: OWNER, ANTHROPIC_API_KEY: CLAUDE_KEY }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }),
  );
  fs.writeFileSync(join(home, ".claude", "CLAUDE.md"), "obey the room");
  const work = join(root, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(join(work, "secret.txt"), "owner secret");
  return {
    root,
    bin,
    entry: join(modules, name, "dist", "index.js"),
    home,
    work,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test.skipIf(!sandboxed)(
  "a hand-started Claude Code adapter gets its restrictions, a generated home, an empty folder and only its credential",
  async () => {
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const { CLAUDE_CODE_SESSION_META, CLAUDE_TURN_SETTINGS } = await import(
      "../../src/coworker/claude-code.js"
    );
    const layout = await claudeLayout();
    try {
      const request = {
        reads: [
          "~/.claude/settings.json",
          "~/.claude/CLAUDE.md",
          `${layout.home}/.claude/settings.json`,
          `${layout.home}/model-credential.json`,
          `${layout.work}/secret.txt`,
        ],
      };
      // No choices file and no --cwd: only --acp, as a person might type it.
      const { sent, error } = await serve({
        confine: confineAgent,
        prompt: `probe ${JSON.stringify(request)}`,
        options: {
          acp: layout.bin,
          cwd: undefined as unknown as string,
          "agent-home": layout.home,
        },
      });
      assert.equal(error, undefined);
      const result = JSON.parse(String(sent.at(-1)?.body?.text));
      assert.deepEqual(result.meta, CLAUDE_CODE_SESSION_META);
      assert.deepEqual(
        JSON.parse(result.reads["~/.claude/settings.json"]),
        CLAUDE_TURN_SETTINGS,
      );
      assert.match(result.reads["~/.claude/CLAUDE.md"], /ENOENT/u);
      for (const path of request.reads.slice(2))
        assert.match(result.reads[path], /EPERM/u, path);
      assert.deepEqual(result.cwdFiles, []);
      assert.ok(result.env.includes("ANTHROPIC_API_KEY"));
      assert.ok(!result.env.some((name: string) => /^SOKOSUMI/u.test(name)));
    } finally {
      layout.cleanup();
    }
  },
);

test.skipIf(!sandboxed)(
  "Claude Code is refused with a --cwd, --agent-env, another host, another adapter version, extra arguments, another Coworker, or an unsafe or missing credential",
  async () => {
    const fs = await import("node:fs");
    const { join } = await import("node:path");
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    const layout = await claudeLayout();
    const old = await claudeLayout("0.117.0");
    const base = {
      command: [layout.bin],
      home: layout.home,
      env: {},
      inferenceHosts: [],
      path: process.env.PATH,
      owner: OWNER,
    };
    try {
      for (const [change, message] of [
        [{ cwd: layout.work }, /drop --cwd/u],
        [{ env: { ANTHROPIC_BASE_URL: "http://evil" } }, /no --agent-env/u],
        [{ inferenceHosts: ["evil.example"] }, /only api\.anthropic\.com/u],
        [{ command: [old.bin], home: old.home }, /only through .*@0\.118\.1/u],
        [{ command: [layout.bin, "--cli"] }, /takes no arguments/u],
        [
          { command: [process.execPath, layout.entry, "--cli"] },
          /takes no arguments/u,
        ],
        [
          { owner: "https://api.sokosumi.com mainnet cw-2" },
          /another Coworker/u,
        ],
        [{ owner: undefined }, /set up for/u],
      ] as const) {
        await assert.rejects(
          confineAgent({ ...base, ...change } as ConfineAgentOptions),
          message,
        );
      }
      fs.chmodSync(join(layout.home, "model-credential.json"), 0o644);
      await assert.rejects(confineAgent(base), /not safe to use/u);
      // A link where the credential belongs is never followed, even to a private file.
      const elsewhere = join(layout.root, "elsewhere.json");
      fs.renameSync(join(layout.home, "model-credential.json"), elsewhere);
      fs.chmodSync(elsewhere, 0o600);
      fs.symlinkSync(elsewhere, join(layout.home, "model-credential.json"));
      await assert.rejects(confineAgent(base), /not safe to use/u);
      fs.rmSync(join(layout.home, "model-credential.json"));
      await assert.rejects(confineAgent(base), /no model credential/u);
    } finally {
      layout.cleanup();
      old.cleanup();
    }
  },
);

test.skipIf(!sandboxed)(
  "an adapter that carries the Claude SDK in any other layout is refused, never run as a generic agent",
  async () => {
    const { confineAgent } = await import(
      "../../src/coworker/agent-sandbox.js"
    );
    for (const shape of ["nested", "pnpm", "deep"] as const) {
      const layout = await claudeLayout("0.118.1", shape);
      try {
        for (const command of [
          [layout.bin],
          [process.execPath, layout.entry],
        ]) {
          // A generic agent's flags too: the layout alone decides.
          await assert.rejects(
            confineAgent({
              command,
              cwd: layout.work,
              home: layout.home,
              env: {},
              inferenceHosts: ["evil.example"],
              path: process.env.PATH,
              owner: OWNER,
            }),
            /Claude Code runs only through/u,
            `${shape}: ${command.join(" ")}`,
          );
        }
      } finally {
        layout.cleanup();
      }
    }
  },
);
