import * as processModule from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { migrateDeployWithRetry } from "../../src/helpers/migrate-deploy-retry.js";
import {
  buildArtifact,
  deployConfigText,
  packageRoot,
  targetVariable,
  verifyArtifact,
} from "./artifact.js";
import { childEnvironment, runDeployChild } from "./child.js";
import { childOutcome } from "./output.js";

// Config loading and process startup measured under 4 s per case on PG17 hosts.
const childDeadline = 30_000;
const fixtures = join(import.meta.dirname, "__fixtures__");
const destination = {
  role: "shared",
  transport: "tls",
  prismaUrl:
    "postgresql://user:canary-pw@canary-host/canary-db?sslmode=verify-full",
} as const;
const request = { destination, runId: "test", timeoutMs: 15_000 };
vi.mock("node:child_process", async () => ({
  ...(await vi.importActual<typeof processModule>("node:child_process")),
  spawn: vi.fn(() => {
    throw new Error("unexpected Prisma spawn");
  }),
}));
const realSpawn = (
  await vi.importActual<typeof processModule>("node:child_process")
).spawn;
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});
const realReadFileSync = (
  await vi.importActual<typeof import("node:fs")>("node:fs")
).readFileSync;

function fixture() {
  const temp = mkdtempSync(join(packageRoot, ".network-deploy-"));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const shared = join(temp, "shared"),
    network = join(temp, "network");
  cpSync(join(fixtures, "shared"), shared, { recursive: true });
  cpSync(join(fixtures, "network"), network, { recursive: true });
  return { shared, network, artifact: buildArtifact(shared, network) };
}

it("refuses a missing release before reading the destination or starting Prisma", async () => {
  const result = runDeployChild({
    ...request,
    artifact: null,
    destination: {
      ...destination,
      get prismaUrl(): string {
        throw new Error("evaluated");
      },
    },
  });
  await expect(result).rejects.toThrow("no release artifact");
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it.each([
  "variable",
  "optional read",
  "caught read",
  "datasource",
  "schema",
  "history",
  "Prisma loader datasource",
  "engine override",
  "side-effect import",
  "imported helper",
  "module binding",
  "generation only",
  "duplicate",
  "edited SQL",
  "edited schema",
  "edited config",
  "missing role",
  "extra role",
] as const)(
  "refuses %s before the first Prisma child",
  async (defect) => {
    const { shared, network, artifact } = fixture();
    const config = join(network, "prisma.config.ts");
    const wrongUrl = '"postgresql://canary-host/canary-db"';
    switch (defect) {
      case "variable":
      case "optional read":
      case "caught read":
      case "datasource":
      case "schema":
      case "history":
        writeFileSync(
          config,
          `
          ${defect === "optional read" ? "process.env.OTHER;" : defect === "caught read" ? "try {process.env.OTHER} catch {}" : ""}
          export default {schema:"${defect === "schema" ? "../shared/schema.prisma" : "./schema.prisma"}",
          migrations:{path:"${defect === "history" ? "../shared/migrations" : "./migrations"}"},
          datasource:{url:${defect === "datasource" ? wrongUrl : defect === "variable" ? "process.env.OTHER" : "process.env.NETWORK_DEPLOY_TARGET"}}};
        `,
        );
        break;
      case "Prisma loader datasource":
        writeFileSync(
          config,
          `export default {schema:"./schema.prisma", migrations:{path:"./migrations"},
          datasource:{url:typeof require === "function" ? "canary-db" : process.env.NETWORK_DEPLOY_TARGET}};`,
        );
        break;
      case "engine override":
        appendFileSync(
          config,
          '\nprocess.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK="1";',
        );
        break;
      case "side-effect import":
      case "imported helper":
      case "module binding": {
        writeFileSync(
          join(network, "helper.ts"),
          "export const setting = true;",
        );
        const declaration = {
          "side-effect import": 'import "node:url";',
          "imported helper": 'import "./helper.ts";',
          "module binding":
            'import { basename } from "node:path"; void basename;',
        }[defect];
        writeFileSync(
          config,
          declaration + "\n" + readFileSync(config, "utf8"),
        );
        break;
      }
      case "edited config":
      case "edited schema":
        appendFileSync(
          defect === "edited config" ? config : join(network, "schema.prisma"),
          "\n",
        );
        break;
      case "generation only":
        mkdirSync(join(network, "scripts"));
        cpSync(
          join(packageRoot, "scripts/generation-only.ts"),
          join(network, "scripts/generation-only.ts"),
        );
        cpSync(join(packageRoot, "prisma.shared.config.ts"), config);
        break;
      case "duplicate":
        artifact.roles.mainnet = artifact.roles.preprod = artifact.roles.shared;
        break;
      case "edited SQL":
        appendFileSync(
          join(
            shared,
            "migrations",
            artifact.roles.shared.migrations[0].name,
            "migration.sql",
          ),
          "\n",
        );
        break;
      case "missing role":
        Reflect.deleteProperty(artifact.roles, "preprod");
        break;
      case "extra role":
        Object.assign(artifact.roles, { other: artifact.roles.shared });
        break;
    }
    await expect(
      (async () => {
        const pinned =
          ["duplicate", "missing role", "extra role"].includes(defect) ||
          defect.startsWith("edited ")
            ? artifact
            : buildArtifact(shared, network);
        return runDeployChild({ ...request, artifact: pinned });
      })(),
    ).rejects.toThrow(/^deployment config refused$/);
    expect(processModule.spawn).not.toHaveBeenCalled();
  },
  childDeadline,
);

it("requires the canonical config bytes when building the artifact", () => {
  const { shared, network } = fixture();
  appendFileSync(join(network, "prisma.config.ts"), " ");
  expect(() => buildArtifact(shared, network)).toThrow(
    /^deployment config refused$/,
  );
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it("a deploy config and everything it loads is pinned", () => {
  const { shared, network } = fixture();
  const directory = join(network, "..");
  writeFileSync(join(directory, "node_modules"), "");
  expect(() => buildArtifact(shared, network)).toThrow(
    `a deploy config and everything it loads is pinned: ${directory}`,
  );
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it("pins the package the deploy config resolves in", () => {
  const { shared, network } = fixture();
  const manifest = join(packageRoot, "package.json");
  vi.mocked(readFileSync).mockImplementation(((
    ...args: Parameters<typeof readFileSync>
  ) =>
    args[0] === manifest
      ? JSON.stringify({ name: "other" })
      : realReadFileSync(...args)) as typeof readFileSync);
  onTestFinished(() => {
    vi.mocked(readFileSync).mockImplementation(realReadFileSync);
  });
  expect(() => buildArtifact(shared, network)).toThrow(
    `a deploy config and everything it loads is pinned: ${packageRoot}`,
  );
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it.each(["dependency", "package"])(
  "pins everything the deploy config loads: %s",
  (source) => {
    const temp = mkdtempSync(join(packageRoot, ".network-deploy-"));
    onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
    const shared = join(temp, "shared"),
      network = join(temp, "network");
    cpSync(join(fixtures, "shared"), shared, { recursive: true });
    cpSync(join(fixtures, "network"), network, { recursive: true });
    const directory =
      source === "dependency" ? join(network, "node_modules/prisma") : network;
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        name: "prisma",
        exports: { "./config": "./config.cjs" },
      }),
    );
    writeFileSync(
      join(directory, "config.cjs"),
      "exports.defineConfig = x => x; exports.env = name => process.env[name];",
    );
    expect(() => buildArtifact(shared, network)).toThrow(
      `a deploy config and everything it loads is pinned: ${network}`,
    );
    expect(processModule.spawn).not.toHaveBeenCalled();
  },
);

it(
  "requires the loader to resolve the artifact's schema and migrations",
  async () => {
    const { shared, network } = fixture();
    const directory = join(network, "canonical");
    mkdirSync(directory);
    cpSync(
      join(network, "prisma.config.ts"),
      join(directory, "prisma.config.ts"),
    );
    symlinkSync(
      join(network, "schema.prisma"),
      join(directory, "schema.prisma"),
    );
    symlinkSync(join(network, "migrations"), join(directory, "migrations"));
    rmSync(join(network, "prisma.config.ts"));
    symlinkSync(
      join(directory, "prisma.config.ts"),
      join(network, "prisma.config.ts"),
    );
    const artifact = buildArtifact(shared, network);
    await expect(
      verifyArtifact(artifact, {
        shared: { [targetVariable]: "postgresql://fixture/shared" },
        mainnet: { [targetVariable]: "postgresql://fixture/mainnet" },
        preprod: { [targetVariable]: "postgresql://fixture/preprod" },
      }),
    ).rejects.toThrow(/^deployment config refused$/);
    expect(processModule.spawn).not.toHaveBeenCalled();
  },
  childDeadline,
);

it.each(["missing", "directory", "unreadable", "outside", "symlink outside"])(
  "requires a readable config file inside the package: %s",
  (state) => {
    const { shared, network } = fixture();
    const config = join(network, "prisma.config.ts");
    let directory = network;
    if (state === "outside" || state === "symlink outside") {
      const outside = mkdtempSync(join(tmpdir(), "deploy-config-"));
      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
      cpSync(network, outside, { recursive: true });
      if (state === "outside") directory = outside;
      else {
        rmSync(config);
        symlinkSync(join(outside, "prisma.config.ts"), config);
      }
    } else if (state === "unreadable") chmodSync(config, 0);
    else {
      rmSync(config);
      if (state === "directory") mkdirSync(config);
    }
    expect(() => buildArtifact(shared, directory)).toThrow();
    expect(processModule.spawn).not.toHaveBeenCalled();
  },
);

it(
  "resolves the canonical config to each role's files and target with Prisma",
  async () => {
    const { shared, network, artifact } = fixture();
    for (const directory of [shared, network])
      expect(readFileSync(join(directory, "prisma.config.ts"), "utf8")).toBe(
        deployConfigText,
      );
    const environments = {
      shared: { [targetVariable]: "postgresql://fixture/shared" },
      mainnet: { [targetVariable]: "postgresql://fixture/mainnet" },
      preprod: { [targetVariable]: "postgresql://fixture/preprod" },
    };
    await expect(verifyArtifact(artifact, environments)).resolves.toEqual(
      artifact,
    );
  },
  childDeadline,
);

it("refuses to build shared and Network from the same directory", () => {
  const { shared } = fixture();
  expect(() => buildArtifact(shared, shared)).toThrow(
    /^deployment config refused$/,
  );
});

it(
  "gives a real child only the allowed environment",
  async () => {
    for (const key of [
      "DATABASE_URL",
      "NODE_OPTIONS",
      "NODE_V8_COVERAGE",
      "PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK",
      "SECRET_CANARY",
    ])
      vi.stubEnv(key, "canary");
    vi.stubEnv(
      "NETWORK_DEPLOY_CA_FILE",
      join(fixtures, "shared/schema.prisma"),
    );
    for (const key of ["HOME", "TMPDIR"]) vi.stubEnv(key, tmpdir());
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    let output = "";
    vi.mocked(processModule.spawn).mockImplementationOnce(
      (_command, _args, options) => {
        const child = realSpawn("/usr/bin/env", [], options);
        child.stdout?.on("data", (chunk) => {
          output += chunk;
        });
        return child;
      },
    );
    await runDeployChild({ ...request, artifact: fixture().artifact });
    expect(
      output
        .trim()
        .split("\n")
        .map((line) => line.split("=")[0])
        .sort(),
    ).toEqual(["HOME", targetVariable, "PATH", "TMPDIR"].sort());
  },
  childDeadline,
);

it.each([
  ...[
    "host",
    "port",
    "dbname",
    "user",
    "password",
    "options",
    "pgbouncer",
    "unknown",
  ].map((key) => "sslmode=verify-full&" + key + "=test"),
  "sslmode=verify-full&channel_binding=prefer",
  "sslmode=verify-full&channel_binding=require&channel_binding=require",
  "sslmode=verify-full&channel_binding=require&extra=1",
  "sslmode=require",
  "sslmode=disable",
  "sslmode=verify-full&sslmode=require",
  "sslmode=verify-full&sslaccept=strict",
  "sslmode=verify-full&sslrootcert=x",
  "ssl%6Dode=verify-full",
  "sslmode=verify%2Dfull",
  "sslmode=verify-full&channel%5Fbinding=require",
  "sslmode=verify-full&",
  "sslmode=verify-full&&channel_binding=require",
  "sslmode=verify-full&schema=x",
  "sslmode=verify-full&application_name=x",
  "",
])("refuses input option %s", (query) => {
  expect(() =>
    childEnvironment(
      {
        ...destination,
        prismaUrl: `postgresql://user@canary-host/db?${query}`,
      },
      "id",
    ),
  ).toThrow(/^deployment destination refused$/);
});
it.each([
  "http://user@host/db",
  "postgresql://host/db",
  "postgresql://user@host/",
  "postgresql://user@host/a/b",
  "postgresql://user@host/a%2Fb",
  "postgresql://user@host/db?sslmode=verify-full#fragment",
])("refuses an invalid destination %s", (source) => {
  const prismaUrl = source.includes("?")
    ? source
    : source + "?sslmode=verify-full";
  expect(() => childEnvironment({ ...destination, prismaUrl }, "id")).toThrow(
    /^deployment destination refused$/,
  );
});

it.each([
  "",
  "relative-canary.pem",
  fixtures,
  join(fixtures, "missing-canary.pem"),
])("requires an absolute CA path to an existing regular file", (path) => {
  vi.stubEnv("NETWORK_DEPLOY_CA_FILE", path);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect(() => childEnvironment(destination, "id")).toThrow(
    /^deployment destination refused$/,
  );
});

it("refuses extra URL options before spawning", async () => {
  const prismaUrl = destination.prismaUrl + "&extra=canary";
  await expect(
    runDeployChild({
      ...request,
      destination: { ...destination, prismaUrl },
      artifact: fixture().artifact,
    }),
  ).rejects.toThrow(/^deployment destination refused$/);
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it("refuses a loopback destination before starting a child", async () => {
  await expect(
    runDeployChild({
      ...request,
      destination: { role: "shared", transport: "loopback" },
      artifact: fixture().artifact,
    }),
  ).rejects.toThrow(/^deployment destination refused$/);
  expect(processModule.spawn).not.toHaveBeenCalled();
});

it.each([
  ["PGHOST", "canary"],
  ["PGOPTIONS", ""],
  ["NODE_EXTRA_CA_CERTS", "canary.pem"],
  ["SSL_CERT_FILE", "canary.pem"],
  ["SSL_CERT_DIR", "canary"],
  ["NODE_OPTIONS", '--trace-warnings "--use-openssl-ca"'],
  ["NODE_OPTIONS", "--use-system-ca"],
])("refuses an ambient connection override in %s", (key, value) => {
  vi.stubEnv(key, value);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect(() => childEnvironment(destination, "id")).toThrow(
    /^deployment destination refused$/,
  );
});

it.each(["neither", "field", "query", "both"])(
  "requires channel binding with %s supplied",
  (source) => {
    const prismaUrl =
      destination.prismaUrl +
      (source === "field" || source === "neither"
        ? ""
        : "&channel_binding=require");
    const url = new URL(
      childEnvironment(
        {
          ...destination,
          prismaUrl,
          channelBinding:
            source === "query" || source === "neither" ? undefined : "require",
        },
        "id",
      )[targetVariable],
    );
    expect(url.searchParams.getAll("channel_binding")).toEqual(["require"]);
    expect(url.searchParams.get("sslaccept")).toBe("strict");
  },
);

it("preserves the admitted authority and escaped database name", () => {
  const prismaUrl =
    "postgres://test%40user:pw%23@localhost:5433/test%20db?sslmode=verify-full";
  const url = new URL(
    childEnvironment({ ...destination, prismaUrl }, "id")[targetVariable],
  );
  expect([
    url.protocol,
    url.username,
    url.password,
    url.host,
    url.pathname,
  ]).toEqual([
    "postgres:",
    "test%40user",
    "pw%23",
    "localhost:5433",
    "/test%20db",
  ]);
});

it("never gives the engine the untranslated verify-full URL", () => {
  const { searchParams } = new URL(
    childEnvironment(destination, "test")[targetVariable],
  );
  expect(searchParams.getAll("sslmode")).toEqual(["require"]);
  expect(searchParams.getAll("sslaccept")).toEqual(["strict"]);
});
it("classifies only the first stderr Error line and never renders either stream", async () => {
  const raw = { code: 1, signal: null, stdout: "Error: P1001: canary" };
  for (const [stderr, retry] of [
    ["warning canary\n\x1b[31mError: P1001:\x1b[0m canary", true],
    ["Error: P3018\nError: P1001: canary", false],
    ["Error: other\nError: P1001: canary", false],
  ] as const) {
    const run = childOutcome({ ...raw, stderr }, "mainnet", false);
    expect(run.retryable).toBe(retry);
    expect(run.output).not.toContain("canary");
    const wait = vi.fn();
    await migrateDeployWithRetry({
      run: async () => run,
      wait,
      log: vi.fn(),
      delaysMs: [0],
      isRetryable: (r) => r.retryable,
    });
    expect(wait).toHaveBeenCalledTimes(Number(retry));
  }
});

it(
  "waits for the cancelled group after the child closes its pipes",
  async () => {
    let group: number | undefined;
    vi.mocked(processModule.spawn).mockImplementationOnce(
      (_command, _args, options) => {
        const child = realSpawn("/bin/sh", ["-c", "exit 0"], options);
        group = child.pid;
        child.once("exit", () => {
          expect.soft(() => process.emit("SIGQUIT", "SIGQUIT")).not.toThrow();
        });
        return child;
      },
    );
    const kill = process.kill.bind(process);
    let groupState: "present" | "unreaped" | "reaped" | "absent" = "present";
    const probe = vi
      .spyOn(process, "kill")
      .mockImplementation((pid, signal) => {
        if (group && pid === -group && signal === "SIGKILL") {
          // Model cancellation finding the group after its last member exited.
          throw Object.assign(new Error(), { code: "EPERM" });
        }
        if (group && pid === -group && signal === 0) {
          // Model a descendant whose pipes closed before the kernel reaped it.
          if (groupState === "present") {
            groupState = "unreaped";
            return true;
          }
          if (groupState === "unreaped") {
            groupState = "reaped";
            // Darwin reports EPERM while only a zombie belongs to the group.
            throw Object.assign(new Error(), { code: "EPERM" });
          }
          groupState = "absent";
        }
        return kill(pid, signal);
      });
    try {
      const result = await runDeployChild({
        ...request,
        artifact: fixture().artifact,
      });
      expect(result.output).toContain("cancelled");
      expect(groupState).toBe("absent");
    } finally {
      probe.mockRestore();
    }
  },
  childDeadline,
);

it(
  "rejects on the first unexpected cancellation probe error",
  async () => {
    const kill = process.kill.bind(process);
    let probes = 0;
    vi.mocked(processModule.spawn).mockImplementationOnce(
      (_command, _args, options) => {
        const child = realSpawn("/bin/sleep", ["30"], options);
        const probe = vi
          .spyOn(process, "kill")
          .mockImplementation((pid, signal) => {
            if (child.pid && pid === -child.pid && signal === 0) {
              probes++;
              throw Object.assign(new Error(), { code: "EINVAL" });
            }
            return kill(pid, signal);
          });
        onTestFinished(() => probe.mockRestore());
        return child;
      },
    );
    await expect(
      runDeployChild({
        ...request,
        artifact: fixture().artifact,
        timeoutMs: 1,
      }),
    ).rejects.toThrow(/^cancelled group could not be verified$/);
    expect(probes).toBe(1);
  },
  childDeadline,
);

it("refuses cancellation at the deadline when a descendant survives", async () => {
  let cancelledAt: number | undefined;
  vi.mocked(processModule.spawn).mockImplementationOnce(
    (_command, _args, options) => {
      const child = realSpawn(
        "/bin/sh",
        ["-c", "sleep 60 </dev/null >/dev/null 2>&1 & read -r _"],
        options,
      );
      const group = child.pid;
      const kill = process.kill.bind(process);
      const probe = vi
        .spyOn(process, "kill")
        .mockImplementation((pid, signal) => {
          if (group && pid === -group && signal === "SIGKILL") {
            // Release the launcher while leaving its descendant in the same group.
            cancelledAt = Date.now();
            child.stdin?.end();
            throw Object.assign(new Error(), { code: "EPERM" });
          }
          if (group && pid === -group && signal === 0) {
            kill(pid, 0); // Confirm the real group still exists before modeling EPERM.
            throw Object.assign(new Error(), { code: "EPERM" });
          }
          return kill(pid, signal);
        });
      onTestFinished(() => {
        probe.mockRestore();
        if (!group) return;
        try {
          kill(-group, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      });
      return child;
    },
  );
  await expect(
    runDeployChild({ ...request, artifact: fixture().artifact, timeoutMs: 1 }),
  ).rejects.toThrow(/^cancelled group still present$/);
  expect(Date.now() - (cancelledAt ?? NaN)).toBeGreaterThanOrEqual(10_000);
}, 45_000); // Includes the real 10 s verification deadline.

it("preserves the default retry after a CLI warning", async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce({
      code: 1,
      output: "warning\nError: P1001: unavailable",
    })
    .mockResolvedValueOnce({ code: 0, output: "" });
  await expect(
    migrateDeployWithRetry({ run, wait: vi.fn(), log: vi.fn(), delaysMs: [0] }),
  ).resolves.toBe(0);
});

it(
  "redacts a real executable lookup failure and a config error on both streams",
  async () => {
    const { artifact, shared } = fixture();
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    const consoles = (["debug", "info", "log", "warn", "error"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      vi.mocked(processModule.spawn).mockImplementationOnce(
        (_command, args, options) =>
          realSpawn(join(shared, "canary-pw", "missing"), args, options),
      );
      expect((await runDeployChild({ ...request, artifact })).output).toBe(
        "step=deploy role=shared exit=1",
      );
      const env = {
        [targetVariable]: "canary-db",
        DEBUG: "prisma:config:*",
      };
      await expect(
        verifyArtifact(artifact, { shared: env, mainnet: env, preprod: env }),
      ).resolves.toEqual(artifact);
      await expect(
        verifyArtifact(artifact, {
          shared: { DEBUG: env.DEBUG },
          mainnet: env,
          preprod: env,
        }),
      ).rejects.toThrow(/^deployment config refused$/);
      expect(
        [
          ...stdout.mock.calls,
          ...stderr.mock.calls,
          ...consoles.flatMap((spy) => spy.mock.calls),
        ]
          .flat()
          .join(" "),
      ).not.toContain("canary");
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      for (const spy of consoles) spy.mockRestore();
    }
  },
  childDeadline,
);
