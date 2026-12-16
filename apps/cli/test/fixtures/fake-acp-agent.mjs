// A deterministic ACP v1 agent for CLI tests. Each prompt asks for one
// permission, then answers `echo: <prompt> (<permission outcome>)`.
// A prompt containing "slow" waits 3.2 s first, so a lease renewal runs.
// A prompt containing "crash" exits without answering; one containing
// "codex-deny" ends the turn as cancelled on a denial, as codex-acp does.
import { createInterface } from "node:readline";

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
    send({ id: message.id, result: { sessionId: "session-1" } });
  } else if (message.method === "session/prompt") {
    const { sessionId, prompt } = message.params;
    const text = prompt.map((block) => block.text).join("");
    if (text.includes("crash")) process.exit(3);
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
