import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { digest } from "../network-rehearsal/catalog.js";
import * as dest from "../network-rehearsal/destination.js";
import * as session from "../network-rehearsal/placement-session.js";
import * as deployArtifact from "./artifact.js";
import { runGuardedDeploy, runRebindPreview } from "./rebind-preview.js";
import * as supervisor from "./supervisor.js";

const fixtures = join(import.meta.dirname, "__fixtures__");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const canary = "rebind-private-value";
const direct = `postgresql://${canary}:${canary}@${canary}.invalid/${canary}`;
const parentDigest = digest(JSON.stringify(["parent.invalid", "5432"]));
const liveDigest = digest(JSON.stringify([`${canary}.invalid`, "5432"]));
const environment = {
  ...names,
  DATABASE_URL_UNPOOLED: direct,
  NETWORK_PREVIEW_PARENT_DIGEST: parentDigest,
};
const fixture = () =>
  deployArtifact.buildArtifact(
    join(fixtures, "shared"),
    join(fixtures, "network"),
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("preview rebind gate", () => {
  it("runs only the supervisor when NETWORK_PREVIEW_PARENT_DIGEST is unset", async () => {
    const withPlacement = vi.spyOn(session, "withPlacement");
    vi.spyOn(supervisor, "runDeploySupervisor").mockResolvedValue(75);
    const lines: string[] = [];
    const env = { ...names, DATABASE_URL_UNPOOLED: direct };
    const code = await runGuardedDeploy({
      artifact: fixture(),
      env,
      log: (line) => lines.push(line),
    });
    expect(code).toBe(75);
    expect(withPlacement).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it("refuses before any socket when VERCEL_ENV=production and the variable is set", async () => {
    const withPlacement = vi.spyOn(session, "withPlacement");
    const runSupervisor = vi
      .spyOn(supervisor, "runDeploySupervisor")
      .mockResolvedValue(0);
    const lines: string[] = [];
    const code = await runGuardedDeploy({
      artifact: fixture(),
      env: { ...environment, VERCEL_ENV: "production" },
      log: (line) => lines.push(line),
    });
    expect(code).toBe(2);
    expect(withPlacement).not.toHaveBeenCalled();
    expect(runSupervisor).not.toHaveBeenCalled();
    expect(lines).toEqual(["refused"]);

    vi.stubEnv("VERCEL_ENV", "production");
    const inheritedLines: string[] = [];
    expect(
      await runRebindPreview({
        env: environment,
        log: (line) => inheritedLines.push(line),
      }),
    ).toBe(2);
    expect(withPlacement).not.toHaveBeenCalled();
    expect(inheritedLines).toEqual(["refused"]);
  });

  it.each([
    ["empty", ""],
    ["short", "a".repeat(63)],
    ["long", "a".repeat(65)],
    ["uppercase", "A".repeat(64)],
    ["non-hex", "g".repeat(64)],
    ["leading whitespace", " " + "a".repeat(64)],
    ["trailing newline", "a".repeat(64) + "\n"],
  ])(
    "refuses %s NETWORK_PREVIEW_PARENT_DIGEST before any socket",
    async (_label, badDigest) => {
      const withPlacement = vi.spyOn(session, "withPlacement");
      const runSupervisor = vi
        .spyOn(supervisor, "runDeploySupervisor")
        .mockResolvedValue(0);
      const lines: string[] = [];
      const code = await runGuardedDeploy({
        artifact: fixture(),
        env: { ...environment, NETWORK_PREVIEW_PARENT_DIGEST: badDigest },
        log: (line) => lines.push(line),
      });
      expect(code).toBe(2);
      expect(withPlacement).not.toHaveBeenCalled();
      expect(runSupervisor).not.toHaveBeenCalled();
      expect(lines).toEqual(["refused"]);
      expect(lines.join("\n")).not.toContain(badDigest.trim() || canary);
    },
  );

  it("refuses before any socket when the live endpoint digest equals the parent digest", async () => {
    const withPlacement = vi.spyOn(session, "withPlacement");
    const runSupervisor = vi
      .spyOn(supervisor, "runDeploySupervisor")
      .mockResolvedValue(0);
    const lines: string[] = [];
    const code = await runGuardedDeploy({
      artifact: fixture(),
      env: { ...environment, NETWORK_PREVIEW_PARENT_DIGEST: liveDigest },
      log: (line) => lines.push(line),
    });
    expect(code).toBe(2);
    expect(withPlacement).not.toHaveBeenCalled();
    expect(runSupervisor).not.toHaveBeenCalled();
    expect(lines).toEqual(["refused"]);
    expect(lines.join("\n")).not.toContain(liveDigest);
  });

  it("refuses PG-prefixed and invalid destinations before any socket via admitDestination", async () => {
    const withPlacement = vi.spyOn(session, "withPlacement");
    const runSupervisor = vi
      .spyOn(supervisor, "runDeploySupervisor")
      .mockResolvedValue(0);
    const cases: Record<string, string | undefined>[] = [
      { PGHOST: canary },
      { PGPORT: "5432" },
      { PGDATABASE: canary },
      { PGUSER: canary },
      { PGPASSWORD: canary },
      { PGSSLMODE: "disable" },
      { SSL_CERT_FILE: canary },
      { DATABASE_URL_UNPOOLED: undefined },
      { DATABASE_URL_UNPOOLED: direct.replace(".invalid", "-pooler.invalid") },
      {
        VERCEL_ENV: "preview",
        DATABASE_URL: direct.replace(".invalid", "-other-pooler.invalid"),
      },
      { DATABASE_SCHEMA_SHARED: "public" },
    ];
    for (const extra of cases) {
      const lines: string[] = [];
      const code = await runGuardedDeploy({
        artifact: fixture(),
        env: { ...environment, ...extra },
        log: (line) => lines.push(line),
      });
      expect(code).toBe(2);
      expect(lines).toEqual(["refused"]);
      expect(lines.join("\n")).not.toContain(canary);
    }
    vi.stubEnv("PGHOST", canary);
    const inheritedLines: string[] = [];
    expect(
      await runRebindPreview({
        env: environment,
        log: (line) => inheritedLines.push(line),
      }),
    ).toBe(2);
    expect(inheritedLines).toEqual(["refused"]);
    expect(withPlacement).not.toHaveBeenCalled();
    expect(runSupervisor).not.toHaveBeenCalled();
  });

  it.each([
    [
      "busy when placement lock is held",
      () => Promise.resolve({ outcome: "busy" as const }),
      "busy",
      75,
      false,
    ],
    [
      "refused when placement rejects",
      () => Promise.resolve({ outcome: "refused" as const, reason: canary }),
      "refused",
      2,
      false,
    ],
    [
      "unknown on unexpected connected error",
      () => Promise.reject(new Error(canary)),
      "unknown",
      1,
      false,
    ],
    [
      "rebound and runs supervisor",
      () =>
        Promise.resolve({
          outcome: "done" as const,
          value: "rebound" as const,
        }),
      "rebound",
      75,
      true,
    ],
    [
      "bound and runs supervisor",
      () =>
        Promise.resolve({ outcome: "done" as const, value: "bound" as const }),
      "bound",
      75,
      true,
    ],
  ])(
    "forwards the admitted destination and reports %s",
    async (_label, placementResult, expectedWord, expectedCode, continuesToSupervisor) => {
      const realAdmit = dest.admitDestination;
      let admitted: ReturnType<typeof dest.admitDestination> | undefined;
      vi.spyOn(dest, "admitDestination").mockImplementation((...args) => {
        admitted = realAdmit(...args);
        return admitted;
      });
      let forwardedMatches = false;
      vi.spyOn(session, "withPlacement").mockImplementation(
        async (destination) => {
          forwardedMatches = admitted !== undefined && destination === admitted;
          return placementResult();
        },
      );
      const runSupervisor = vi
        .spyOn(supervisor, "runDeploySupervisor")
        .mockResolvedValue(75);
      const verify = vi
        .spyOn(deployArtifact, "verifyArtifact")
        .mockImplementation(async (value) => value);

      const lines: string[] = [];
      const code = await runGuardedDeploy({
        artifact: fixture(),
        env: environment,
        log: (line) => lines.push(line),
      });

      expect(code).toBe(expectedCode);
      expect(lines).toEqual([expectedWord]);
      expect(forwardedMatches).toBe(true);
      expect(verify).not.toHaveBeenCalled();
      if (!continuesToSupervisor) expect(runSupervisor).not.toHaveBeenCalled();
      const output = lines.join("\n");
      for (const forbidden of [
        canary,
        parentDigest,
        liveDigest,
        "shared",
        "mainnet",
        "preprod",
      ]) {
        expect(output).not.toContain(forbidden);
      }
    },
  );

  it.each([
    ["unset", undefined, false, true, 0],
    ["production", parentDigest, true, false, 2],
    ["valid preview", parentDigest, true, true, 0],
  ])(
    "CLI dispatches no-command entry when variable is %s",
    async (label, digestValue, expectRebind, expectSupervisor, expectedCode) => {
      const previousArgs = process.argv;
      const previousCode = process.exitCode;
      const previousDigest = process.env.NETWORK_PREVIEW_PARENT_DIGEST;
      const previousVercel = process.env.VERCEL_ENV;
      process.argv = [process.execPath, "migrate-deploy-network.ts"];
      if (digestValue === undefined)
        delete process.env.NETWORK_PREVIEW_PARENT_DIGEST;
      else process.env.NETWORK_PREVIEW_PARENT_DIGEST = digestValue;
      if (label === "production") process.env.VERCEL_ENV = "production";
      else delete process.env.VERCEL_ENV;
      if (label === "valid preview") {
        vi.stubEnv("DATABASE_SCHEMA_SHARED", "shared");
        vi.stubEnv("DATABASE_SCHEMA_MAINNET", "mainnet");
        vi.stubEnv("DATABASE_SCHEMA_PREPROD", "preprod");
        vi.stubEnv("DATABASE_URL_UNPOOLED", direct);
      }

      let supervisorCalled = false;
      let placementCalled = false;
      vi.resetModules();
      vi.doMock("../network-rehearsal/placement-session.js", () => ({
        withPlacement: async () => {
          placementCalled = true;
          return { outcome: "done", value: "rebound" };
        },
      }));
      vi.doMock("./supervisor.js", () => ({
        runDeploySupervisor: async () => {
          supervisorCalled = true;
          return 0;
        },
      }));
      const lines: string[] = [];
      vi.spyOn(console, "info").mockImplementation((...values) =>
        lines.push(values.join(" ")),
      );
      try {
        await import("./migrate-deploy-network.js");
        expect(process.exitCode).toBe(expectedCode);
        expect(supervisorCalled).toBe(expectSupervisor);
        expect(placementCalled).toBe(expectRebind && label === "valid preview");
        if (label === "production") expect(lines).toEqual(["refused"]);
        if (label === "unset") expect(lines).toEqual([]);
      } finally {
        process.argv = previousArgs;
        process.exitCode = previousCode;
        if (previousDigest === undefined)
          delete process.env.NETWORK_PREVIEW_PARENT_DIGEST;
        else process.env.NETWORK_PREVIEW_PARENT_DIGEST = previousDigest;
        if (previousVercel === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = previousVercel;
        vi.doUnmock("../network-rehearsal/placement-session.js");
        vi.doUnmock("./supervisor.js");
        vi.resetModules();
      }
    },
  );
});

it.each(["busy", "refused", "unknown"] as const)(
  "reports every role and exits 1 when stopped during %s preview rebind",
  async (outcome) => {
    const stop = new AbortController();
    const lines: string[] = [];
    const runSupervisor = vi
      .spyOn(supervisor, "runDeploySupervisor")
      .mockResolvedValue(0);
    vi.spyOn(session, "withPlacement").mockImplementation(async () => {
      stop.abort();
      if (outcome === "unknown") throw new Error(canary);
      if (outcome === "busy") return { outcome: "busy" };
      return { outcome: "refused", reason: canary };
    });
    expect(
      await runGuardedDeploy({
        env: environment,
        signal: stop.signal,
        log: (line) => lines.push(line),
      }),
    ).toBe(1);
    expect(runSupervisor).not.toHaveBeenCalled();
    expect(lines).toEqual([
      outcome,
      "deployment outcome unknown",
      "step=shared status=not-run",
      "step=mainnet status=not-run",
      "step=preprod status=not-run",
    ]);
  },
);
