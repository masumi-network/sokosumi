import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  type ChildEnv,
  type DeployArtifact,
  packageRoot,
  type Role,
  releaseArtifact,
  roles,
  targetVariable,
  verifyArtifact,
} from "./artifact.js";
import { type ChildExit, childOutcome } from "./output.js";

type Destination = { prismaUrl: string; role: Role };

export function childEnvironment(
  { prismaUrl, role }: Destination,
  runId: string,
): ChildEnv {
  try {
    const url = new URL(prismaUrl);
    const query = url.searchParams;
    if (
      !roles.includes(role) ||
      !/^[A-Za-z0-9_-]{1,47}$/.test(runId) ||
      query.get("sslmode") !== "verify-full" ||
      query.getAll("sslmode").length !== 1 ||
      [...query.keys()].some(
        (key) => /^(ssl|tls)/i.test(key) && key !== "sslmode",
      ) ||
      query.has("schema") ||
      query.has("application_name")
    )
      throw new Error();
    // Prisma 7.10.1 treats libpq's verify-full spelling as prefer.
    query.set("sslmode", "require");
    query.set("sslaccept", "strict");
    const env: ChildEnv = {};
    for (const key of ["PATH", "HOME", "TMPDIR", "NETWORK_DEPLOY_CA_FILE"]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    if (env.NETWORK_DEPLOY_CA_FILE !== undefined) {
      if (!isAbsolute(env.NETWORK_DEPLOY_CA_FILE)) throw new Error();
      query.set("sslcert", env.NETWORK_DEPLOY_CA_FILE);
    }
    query.set("schema", role);
    query.set("application_name", `sokosumi-deploy:${runId}`);
    env[targetVariable] = url.href;
    return env;
  } catch {
    throw new Error("deployment destination refused");
  }
}

async function runPrisma(config: string, env: ChildEnv, timeoutMs: number) {
  let child;
  try {
    child = spawn(
      join(packageRoot, "node_modules/.bin/prisma"),
      ["migrate", "deploy", "--config", config],
      {
        cwd: packageRoot,
        // Node otherwise copies this parent variable into even an explicit env.
        env: { ...env, NODE_V8_COVERAGE: undefined },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch {
    throw new Error("deployment child could not start");
  }
  const pgid = child.pid;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (!pgid) return;
    try {
      process.kill(-pgid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  for (const signal of signals) process.on(signal, cancel);
  const timeout = setTimeout(cancel, timeoutMs);
  try {
    const run = await new Promise<ChildExit>((done) => {
      let stdout = "",
        stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        stderr += chunk;
      });
      // close follows error on a failed spawn. Never render its message.
      child.on("error", () => {});
      child.once("close", (code, signal) =>
        done({
          code: code === null || code < 0 ? 1 : code,
          signal,
          stdout,
          stderr,
        }),
      );
    });
    if (cancelled && pgid) {
      // close waits for the CLI and its pipes. A descendant can close both pipes first.
      const deadline = Date.now() + 10_000;
      for (;;) {
        try {
          process.kill(-pgid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") break;
          throw new Error("cancelled group could not be verified");
        }
        if (Date.now() >= deadline)
          throw new Error("cancelled group still present");
        await wait(25);
      }
    }
    return { run, cancelled };
  } finally {
    clearTimeout(timeout);
    for (const signal of signals) process.off(signal, cancel);
  }
}

export async function runDeployChild({
  destination,
  runId,
  artifact = releaseArtifact,
  timeoutMs,
}: {
  destination: Destination;
  runId: string;
  artifact?: DeployArtifact | null;
  timeoutMs: number;
}) {
  if (!artifact) throw new Error("no release artifact");
  const { role } = destination;
  if (
    !roles.includes(role) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    throw new Error("deployment destination refused");
  const environment = (role: Role) =>
    childEnvironment({ ...destination, role }, runId);
  const environments = {
    shared: environment("shared"),
    mainnet: environment("mainnet"),
    preprod: environment("preprod"),
  };
  const verified = await verifyArtifact(artifact, environments);
  const { run, cancelled } = await runPrisma(
    verified.roles[role].config,
    environments[role],
    timeoutMs,
  );
  const result = childOutcome(run, role, cancelled);
  console.info(result.output);
  return result;
}
