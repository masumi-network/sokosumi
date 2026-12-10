import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { domainToASCII } from "node:url";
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

export type Destination =
  | {
      transport: "tls";
      prismaUrl: string;
      channelBinding?: "require";
      role: Role;
    }
  | { transport: "loopback"; role: Role };

export function childEnvironment(
  destination: Destination,
  runId: string,
): ChildEnv {
  try {
    if (destination.transport !== "tls") throw new Error();
    const { prismaUrl, role } = destination;
    const source = new URL(prismaUrl);
    const database = decodeURIComponent(source.pathname.slice(1));
    const host = source.hostname.toLowerCase();
    const binding = source.searchParams.get("channel_binding");
    if (
      !roles.includes(role) ||
      !/^[A-Za-z0-9_-]{1,47}$/.test(runId) ||
      !/^postgres(?:ql)?:\/\/[^/?#]+\/[^/?#]+\?/.test(prismaUrl) ||
      /[\s\\#]/u.test(prismaUrl) ||
      !source.username ||
      !host ||
      !(
        host.startsWith("[") ||
        (domainToASCII(host) === host &&
          host
            .split(".")
            .every((label) =>
              /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
            ))
      ) ||
      source.port === "0" ||
      !database ||
      database.includes("/") ||
      [
        database,
        decodeURIComponent(source.username),
        decodeURIComponent(source.password),
      ].some((value) => /\p{Cc}/u.test(value)) ||
      (destination.channelBinding !== undefined &&
        destination.channelBinding !== "require") ||
      (binding !== null && binding !== "require") ||
      source.search !== "?" + source.searchParams.toString() ||
      source.searchParams.size !== (binding === null ? 1 : 2) ||
      source.searchParams.get("sslmode") !== "verify-full"
    )
      throw new Error();
    const url = new URL(`${source.protocol}//${source.host}`);
    url.username = source.username;
    url.password = source.password;
    url.pathname = "/" + encodeURIComponent(database);
    const query = url.searchParams;
    // Prisma 7.10.1 treats libpq's verify-full spelling as prefer.
    query.set("sslmode", "require");
    query.set("sslaccept", "strict");
    query.set("channel_binding", "require");
    const env: ChildEnv = {};
    for (const key of ["PATH", "HOME", "TMPDIR"]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    if (
      Object.keys(process.env).some((key) => key.startsWith("PG")) ||
      ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR"].some(
        (key) => process.env[key] !== undefined,
      ) ||
      /(?:^|[\s"'])--use[-_](?:openssl|system)[-_]ca(?:[\s"'=]|$)/.test(
        process.env.NODE_OPTIONS ?? "",
      )
    )
      throw new Error();
    // The engine adds this CA to its roots; required binding also authenticates the server with this role's SCRAM key.
    const ca = process.env.NETWORK_DEPLOY_CA_FILE;
    if (ca !== undefined) {
      if (!isAbsolute(ca) || !statSync(ca).isFile()) throw new Error();
      query.set("sslcert", ca);
    }
    query.set("schema", role);
    query.set("application_name", `sokosumi-deploy:${runId}`);
    env[targetVariable] = url.href;
    return env;
  } catch {
    throw new Error("deployment destination refused");
  }
}

async function runPrisma(args: string[], env: ChildEnv, timeoutMs: number) {
  let child;
  try {
    child = spawn(
      "/bin/sh",
      [
        "-c",
        // Only the watcher inherits the parent pipe. EOF kills its own group,
        // including Prisma if the parent died before it could forward a signal.
        `exec 3<&0
         (read -r _ <&3; kill -KILL "-$$") >/dev/null 2>&1 &
         exec 3<&-
         exec "$@" </dev/null`,
        "deploy",
        join(packageRoot, "node_modules/.bin/prisma"),
        "migrate",
        ...args,
      ],
      {
        cwd: packageRoot,
        // Node otherwise copies this parent variable into even an explicit env.
        env: { ...env, NODE_V8_COVERAGE: undefined },
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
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
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ESRCH" && code !== "EPERM") throw error;
    }
  };
  const signals = ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const;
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
          const { code } = error as NodeJS.ErrnoException;
          if (code === "ESRCH") break;
          // Darwin can return EPERM until the group's last zombie is reaped.
          if (code !== "EPERM")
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

type ChildOptions = {
  destination: Destination;
  runId: string;
  artifact?: DeployArtifact | null;
  timeoutMs: number;
};

async function prepareChild({
  destination,
  runId,
  artifact = releaseArtifact,
  timeoutMs,
}: ChildOptions) {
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
  return { history: verified.roles[role], environment: environments[role] };
}

export async function runDeployChild(options: ChildOptions) {
  const { history, environment } = await prepareChild(options);
  const { run, cancelled } = await runPrisma(
    ["deploy", "--config", history.config],
    environment,
    options.timeoutMs,
  );
  const result = childOutcome(run, options.destination.role, cancelled);
  console.info(result.output);
  return result;
}

export async function runResolveChild(
  options: ChildOptions & {
    mode: "applied" | "rolled-back";
    migrationName: string;
  },
) {
  const { mode, migrationName } = options;
  if (
    typeof migrationName !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(migrationName) ||
    (mode !== "applied" && mode !== "rolled-back")
  )
    throw new Error("migration resolution refused");
  const { history, environment } = await prepareChild(options);
  if (
    mode === "applied" &&
    !history.migrations.some(({ name }) => name === migrationName)
  )
    throw new Error("migration resolution refused");
  const { run, cancelled } = await runPrisma(
    ["resolve", "--" + mode, migrationName, "--config", history.config],
    environment,
    options.timeoutMs,
  );
  const result = childOutcome(
    run,
    options.destination.role,
    cancelled,
    "resolve",
  );
  console.info(result.output);
  return result;
}
