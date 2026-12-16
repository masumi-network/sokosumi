// A deterministic ACP v1 agent for CLI tests. Each prompt asks for one
// permission, then answers `echo: <prompt> (<permission outcome>)`.
// A prompt containing "slow" waits 3.2 s first, so a lease renewal runs.
// A prompt containing "crash" exits without answering; one containing
// "codex-deny" ends the turn as cancelled on a denial, as codex-acp does.
// A prompt `probe {json}` tries what a prompt-injected agent would: read,
// stat, write and run each listed path (`~/` is its HOME), open `port`
// directly and tunnel to each `tunnels` target through HTTPS_PROXY. It
// answers the JSON results.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";

const attempt = (fn) => {
  try {
    return fn();
  } catch (error) {
    return `error ${error.code ?? error.message}`;
  }
};
const dial = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.on("connect", () => resolve("connected") || socket.destroy());
    socket.on("error", (error) => resolve(`error ${error.code}`));
  });
const tunnel = (target) =>
  new Promise((resolve) => {
    const proxy = new URL(process.env.HTTPS_PROXY ?? "http://127.0.0.1:9");
    const socket = connect(Number(proxy.port), proxy.hostname);
    socket.on("connect", () =>
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
    );
    socket.once("data", (data) => {
      resolve(String(data).split("\r\n")[0]);
      socket.destroy();
    });
    socket.on("error", (error) => resolve(`error ${error.code}`));
  });
async function probe(request) {
  const home = (path) => path.replace(/^~\//u, `${process.env.HOME}/`);
  const each = (paths, fn) =>
    Object.fromEntries(
      (paths ?? []).map((path) => [path, attempt(() => fn(home(path)))]),
    );
  let child;
  if (request.child) {
    child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], {
      stdio: "ignore",
    });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
  }
  return {
    childPid: child?.pid,
    reads: each(request.reads, (path) => readFileSync(path, "utf8")),
    stats: each(request.stats, (path) => `size ${statSync(path).size}`),
    writes: each(
      request.writes,
      (path) => writeFileSync(path, "x") ?? "written",
    ),
    execs: each(request.execs, (path) => {
      const run = spawnSync(path, ["--version"]);
      return run.error ? `error ${run.error.code}` : `ran ${run.status}`;
    }),
    direct: request.port ? await dial(request.port) : undefined,
    tunnels: await Promise.all((request.tunnels ?? []).map(tunnel)),
    env: Object.keys(process.env).sort(),
    cwd: process.cwd(),
    cwdFiles: attempt(() => readdirSync(process.cwd())),
    meta: sessionMeta,
  };
}

let nextId = 1000;
const waiting = new Map();
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = (nextId += 1);
    waiting.set(id, resolve);
    send({ id, method, params });
  });

/** The `_meta` the client sent with `session/new`. */
let sessionMeta = null;
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    waiting.get(message.id)?.(message.result ?? message.error);
    return;
  }
  if (message.method === "initialize") {
    send({
      id: message.id,
      result: { protocolVersion: 1, agentCapabilities: {} },
    });
  } else if (message.method === "session/new") {
    sessionMeta = message.params._meta ?? null;
    send({ id: message.id, result: { sessionId: "session-1" } });
  } else if (message.method === "session/prompt") {
    const { sessionId, prompt } = message.params;
    const text = prompt.map((block) => block.text).join("");
    if (text.includes("crash")) process.exit(3);
    if (text === "session-meta") {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: JSON.stringify(sessionMeta) },
          },
        },
      });
      send({ id: message.id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.startsWith("probe ")) {
      const result = await probe(JSON.parse(text.slice(6)));
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: JSON.stringify(result) },
          },
        },
      });
      send({ id: message.id, result: { stopReason: "end_turn" } });
      return;
    }
    const permission = await ask("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "call-1", title: "Run a shell command" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Reject", kind: "reject_once" },
      ],
    });
    const outcome =
      permission?.outcome?.optionId ?? permission?.outcome?.outcome;
    if (text.includes("codex-deny") && outcome !== "allow") {
      send({ id: message.id, result: { stopReason: "cancelled" } });
      return;
    }
    if (text.includes("slow")) await new Promise((r) => setTimeout(r, 3_200));
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `echo: ${text} (${outcome})` },
        },
      },
    });
    send({ id: message.id, result: { stopReason: "end_turn" } });
  } else if (message.method === "session/cancel") {
    // Nothing runs between prompts.
  } else if (message.id !== undefined) {
    send({
      id: message.id,
      error: { code: -32601, message: "Method not found" },
    });
  }
});
process.stdin.on("end", () => process.exit(0));
