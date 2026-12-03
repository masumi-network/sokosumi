import { once } from "node:events";
import { mock } from "node:test";
import type { DeployArtifact } from "../artifact.ts";
import { runDeployChild } from "../child.ts";

if (!process.send) throw new Error("test runner requires IPC");
const [input] = await once(process, "message");
const { prismaUrl, artifact, testClock } = input as {
  prismaUrl: string;
  artifact: DeployArtifact;
  testClock: boolean;
};
const url = new URL(prismaUrl);
if (
  url.hostname !== "127.0.0.1" ||
  !/^\/canary_db_[0-9a-f]{16}$/.test(url.pathname)
)
  throw new Error("fixture database required");
// Keep the real child alive through the witness's readiness deadline.
const timeoutMs = 50_000;
if (testClock) {
  mock.timers.enable({ apis: ["setTimeout"] });
  process.once("message", () => mock.timers.tick(timeoutMs));
}
const result = await runDeployChild({
  artifact,
  destination: { transport: "tls", prismaUrl, role: "shared" },
  runId: "witness",
  timeoutMs,
});
if (testClock) mock.timers.reset();
process.send?.({ retryable: result.retryable });
process.exitCode = result.code;
