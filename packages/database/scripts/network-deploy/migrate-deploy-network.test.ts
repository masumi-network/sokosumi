import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { digest } from "../network-rehearsal/catalog.js";
import { packageRoot } from "./artifact.js";

const seen = vi.hoisted(() => ({
  admissions: [] as { pg: string[]; env: Record<string, string | undefined> }[],
  verify: vi.fn(),
}));

// Each admission records what reached the guard; the second one stops the run.
vi.mock("../network-rehearsal/destination.js", async () => ({
  ...(await vi.importActual<object>("../network-rehearsal/destination.js")),
  admitDestination: (
    _operation: string,
    _role: string,
    env: Record<string, string | undefined>,
  ) => {
    seen.admissions.push({
      pg: [...Object.keys(env), ...Object.keys(process.env)].filter((key) =>
        key.startsWith("PG"),
      ),
      env: { ...env },
    });
    if (seen.admissions.length > 1) throw new Error("admission stopped");
    return { endpointDigest: "0".repeat(64) };
  },
}));
vi.mock("../network-rehearsal/placement-session.js", async () => ({
  ...(await vi.importActual<object>(
    "../network-rehearsal/placement-session.js",
  )),
  withPlacement: async () => ({ outcome: "done", value: "bound" }),
}));
vi.mock("./artifact.js", async () => ({
  ...(await vi.importActual<object>("./artifact.js")),
  verifyArtifact: seen.verify,
}));

const kept = {
  DATABASE_URL: "postgresql://pooled.invalid/app",
  DATABASE_URL_UNPOOLED: "postgresql://direct.invalid/app",
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
  NETWORK_PREPROD_ENABLED: "true",
  NETWORK_DEPLOY_CA_FILE: "/ca.pem",
  VERCEL_ENV: "preview",
};
// Today's five build names plus ones the host could add later.
const inherited = [
  "PGHOST",
  "PGHOST_UNPOOLED",
  "PGDATABASE",
  "PGPASSWORD",
  "PGUSER",
  "PGSSLROOTCERT",
  "PG_NEW_SETTING",
];
const argv = process.argv;

async function runEntry(env: Record<string, string>) {
  seen.admissions.length = 0;
  for (const [key, value] of Object.entries({ ...kept, ...env }))
    vi.stubEnv(key, value);
  for (const key of inherited) vi.stubEnv(key, "inherited");
  process.argv = [argv[0] ?? "node", "migrate-deploy-network.ts"];
  vi.resetModules();
  await import("./migrate-deploy-network.js");
  const code = process.exitCode;
  process.exitCode = undefined;
  return code;
}

afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.unstubAllEnvs();
});

it("removes every PG-prefixed name and keeps the deploy's own variables for the supervisor alone", async () => {
  expect(await runEntry({})).toBe(2);
  expect(seen.admissions).toHaveLength(1);
  expect(seen.admissions[0]?.pg).toEqual([]);
  expect(seen.admissions[0]?.env).toMatchObject(kept);
  expect(seen.admissions[0]?.env.PATH).toBeDefined();
  expect(seen.verify).not.toHaveBeenCalled();
});

it("removes every PG-prefixed name for the preview gate and the supervisor after it", async () => {
  const parent = digest(JSON.stringify(["parent.invalid", "5432"]));
  expect(await runEntry({ NETWORK_PREVIEW_PARENT_DIGEST: parent })).toBe(2);
  expect(seen.admissions).toHaveLength(2);
  for (const admission of seen.admissions) {
    expect(admission.pg).toEqual([]);
    expect(admission.env).toMatchObject({
      ...kept,
      NETWORK_PREVIEW_PARENT_DIGEST: parent,
    });
    expect(admission.env.PATH).toBeDefined();
  }
  expect(seen.verify).not.toHaveBeenCalled();
});

it.each(
  ["SIGTERM", "SIGINT"].flatMap((signal) =>
    ["reconcile", "register-move", "--bootstrap"].map(
      (command) => [signal as NodeJS.Signals, command] as const,
    ),
  ),
)(
  "keeps %s ending %s by signal outside a child",
  async (signal, command) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import { registerHooks } from "node:module";
      registerHooks({ load(url, context, next) {
        if (["recovery", "resolve-move", "bootstrap"].some(name => url.endsWith("/" + name + ".ts"))) return {
          format: "module", shortCircuit: true,
          source: ["runReconcile", "registerMoveBaselines", "runBootstrapDeploy"].map(name =>
            "export async function " + name + "() { process.send('ready'); await new Promise(() => setInterval(() => {}, 1000)); }").join("\\n")
        };
        return next(url, context);
      }});
      process.argv = [process.execPath, "migrate-deploy-network.ts", ${JSON.stringify(command)}];
      await import("./scripts/network-deploy/migrate-deploy-network.ts");
    `,
      ],
      { cwd: packageRoot, stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    const closed = once(child, "close");
    let error = "";
    child.stderr!.on("data", (value) => {
      error += value;
    });
    try {
      const reached = await Promise.race([
        once(child, "message"),
        closed.then(() => {
          throw new Error(error);
        }),
      ]);
      expect(reached[0]).toBe("ready");
      child.kill(signal);
      expect(await closed).toEqual([null, signal]);
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await closed;
    }
  },
  30_000,
);

it("exits 1 immediately on a second stop request", async () => {
  const previousArgs = process.argv;
  const previousCode = process.exitCode;
  const signals = ["SIGTERM", "SIGINT"] as const;
  const counts = signals.map((signal) => process.listenerCount(signal));
  const on = vi.spyOn(process, "on");
  const exit = vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("stopped immediately");
  });
  process.argv = [process.execPath, "migrate-deploy-network.ts"];
  vi.resetModules();
  vi.doMock("./rebind-preview.js", () => ({
    runGuardedDeploy: async ({ signal }: { signal: AbortSignal }) => {
      const handle = on.mock.calls.find(([event]) => event === "SIGTERM")?.[1];
      expect(handle).toBeDefined();
      expect(on.mock.calls.find(([event]) => event === "SIGINT")?.[1]).toBe(
        handle,
      );
      handle!();
      expect(signal.aborted).toBe(true);
      handle!();
      return 0;
    },
  }));
  try {
    await expect(import("./migrate-deploy-network.js")).rejects.toThrow(
      "stopped immediately",
    );
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(signals.map((signal) => process.listenerCount(signal))).toEqual(
      counts,
    );
  } finally {
    for (const [event, listener] of on.mock.calls)
      if (signals.some((signal) => signal === event))
        process.off(event, listener);
    process.argv = previousArgs;
    process.exitCode = previousCode;
    vi.restoreAllMocks();
    vi.doUnmock("./rebind-preview.js");
    vi.resetModules();
  }
}, 30_000);

it.each([0, 1, 2, 75, "throw"] as const)(
  "removes both stop listeners when the run ends with %s",
  async (outcome) => {
    const signals = ["SIGTERM", "SIGINT"] as const;
    const counts = signals.map((signal) => process.listenerCount(signal));
    const previousArgs = process.argv;
    const previousCode = process.exitCode;
    const on = vi.spyOn(process, "on");
    const run = vi.fn(async () => {
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(
        counts.map((count) => count + 1),
      );
      if (outcome === "throw") throw new Error("deployment failed");
      return outcome;
    });
    process.argv = [process.execPath, "migrate-deploy-network.ts"];
    vi.resetModules();
    vi.doMock("./rebind-preview.js", () => ({ runGuardedDeploy: run }));
    try {
      const entry = import("./migrate-deploy-network.js");
      if (outcome === "throw")
        await expect(entry).rejects.toThrow("deployment failed");
      else {
        await entry;
        expect(process.exitCode).toBe(outcome);
      }
      expect(run).toHaveBeenCalledOnce();
      expect(signals.map((signal) => process.listenerCount(signal))).toEqual(
        counts,
      );
    } finally {
      for (const [event, listener] of on.mock.calls)
        if (signals.some((signal) => signal === event))
          process.off(event, listener);
      process.argv = previousArgs;
      process.exitCode = previousCode;
      vi.restoreAllMocks();
      vi.doUnmock("./rebind-preview.js");
      vi.resetModules();
    }
  },
);
