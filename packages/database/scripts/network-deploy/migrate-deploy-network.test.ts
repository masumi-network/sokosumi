import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { packageRoot } from "./artifact.js";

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
