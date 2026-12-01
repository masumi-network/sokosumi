import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import packageJson from "../../package.json" with { type: "json" };
import networkTables from "../../prisma/network-tables.json" with {
  type: "json",
};
import { Prisma, PrismaClient } from "../generated/prisma/client.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURES_ROOT = fileURLToPath(
  new URL("./__fixtures__/prisma-subsets", import.meta.url),
);
const PRISMA_BIN = path.join(PACKAGE_ROOT, "node_modules/.bin/prisma");
const TSC_BIN = path.join(PACKAGE_ROOT, "node_modules/.bin/tsc");
const ACTIVE_GENERATED_DIR = path.join(PACKAGE_ROOT, "src/generated/prisma");
const REAL_PRISMA_DIR = path.join(PACKAGE_ROOT, "prisma");

type Side = "shared" | "network";
type Phase = "current" | "retired";
type Candidate = "c1" | "c2";

const FIXTURE_SIDE_BY_MODEL: Record<string, Side> = {
  Workspace: "shared",
  TaskEvent: "shared",
  CompetitorCheck: "shared",
  SokoBotDelegation: "shared",
  WorkspaceSummary: "shared",
  Job: "network",
  Transaction: "network",
  TaskEventCharge: "network",
  SokoBotDelegationJob: "network",
};

const FIXTURE_VIEW_MODELS = new Set(["WorkspaceSummary"]);

interface RuntimeField {
  name: string;
  kind: string;
  type: string;
  isList?: boolean;
  relationName?: string;
}

interface RuntimeModel {
  dbName: string | null;
  fields: RuntimeField[];
}

interface CrossingRelationEntry {
  ownerModel: string;
  ownerSide: Side;
  fieldName: string;
  targetModel: string;
  targetSide: Side;
  relationName: string | null;
}

interface CommandResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runBin(
  bin: string,
  args: string[],
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): CommandResult {
  try {
    const stdout = execFileSync(bin, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { status: 0, signal: null, stdout, stderr: "" };
  } catch (error) {
    const failed = error as {
      status?: number | null;
      signal?: NodeJS.Signals | null;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: failed.status ?? 1,
      signal: failed.signal ?? null,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

function hashDirectory(rootDir: string): {
  files: Map<string, string>;
  treeDigest: string;
} {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        const fileHash = createHash("sha256")
          .update(readFileSync(fullPath))
          .digest("hex");
        files.set(rel, fileHash);
      }
    }
  };
  walk(rootDir);

  const treeHash = createHash("sha256");
  for (const [rel, fileHash] of [...files.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    treeHash.update(`${rel}\0${fileHash}\n`);
  }
  return { files, treeDigest: treeHash.digest("hex") };
}

function diffFileMaps(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys]
    .filter((key) => before.get(key) !== after.get(key))
    .sort((a, b) => a.localeCompare(b));
}

function renderTemplate(
  relativeFixturePath: string,
  replacements: Record<string, string>,
): string {
  let content = readFileSync(
    path.join(FIXTURES_ROOT, relativeFixturePath),
    "utf8",
  );
  for (const [token, value] of Object.entries(replacements)) {
    content = content.replaceAll(token, value);
  }
  return content;
}

function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

function extractCrossingRelations(
  models: Record<string, RuntimeModel>,
  sideOf: (modelName: string) => Side,
): CrossingRelationEntry[] {
  const entries: CrossingRelationEntry[] = [];
  for (const [modelName, model] of Object.entries(models).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const ownerSide = sideOf(modelName);
    for (const field of model.fields) {
      if (field.kind !== "object") continue;
      const targetSide = sideOf(field.type);
      if (ownerSide !== targetSide) {
        entries.push({
          ownerModel: modelName,
          ownerSide,
          fieldName: field.name,
          targetModel: field.type,
          targetSide,
          relationName: field.relationName ?? null,
        });
      }
    }
  }
  return entries.sort((a, b) =>
    `${a.ownerSide}:${a.ownerModel}.${a.fieldName}`.localeCompare(
      `${b.ownerSide}:${b.ownerModel}.${b.fieldName}`,
    ),
  );
}

function validateUnionLinks(
  unionDir: string,
  allowedSourceRoots: string[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const resolvedRoots = allowedSourceRoots.map((root) => realpathSync(root));
  for (const entry of readdirSync(unionDir, { withFileTypes: true })) {
    const fullPath = path.join(unionDir, entry.name);
    const stat = lstatSync(fullPath);
    if (!stat.isSymbolicLink()) continue;
    if (!existsSync(fullPath)) {
      errors.push(`broken symlink: ${entry.name}`);
      continue;
    }
    const resolvedTarget = realpathSync(fullPath);
    const insideAllowed = resolvedRoots.some(
      (root) =>
        resolvedTarget === root ||
        resolvedTarget.startsWith(`${root}${path.sep}`),
    );
    if (!insideAllowed) {
      errors.push(`symlink escapes owned source roots: ${entry.name}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

async function readGeneratedMetadata(clientDir: string): Promise<{
  models: Record<string, RuntimeModel>;
  modelNames: string[];
  enumExports: string[];
}> {
  const clientMod = (await import(
    pathToFileURL(path.join(clientDir, "client.ts")).href
  )) as {
    Prisma: { ModelName: Record<string, string> };
    PrismaClient: new (options: { adapter: PrismaPg }) => unknown;
  };
  const enumsMod = (await import(
    pathToFileURL(path.join(clientDir, "enums.ts")).href
  )) as Record<string, unknown>;
  const instance = new clientMod.PrismaClient({
    adapter: new PrismaPg({
      connectionString: "postgresql://127.0.0.1:1/none",
    }),
  }) as unknown as {
    _runtimeDataModel: { models: Record<string, RuntimeModel> };
  };
  return {
    models: instance._runtimeDataModel.models,
    modelNames: Object.values(clientMod.Prisma.ModelName).sort((a, b) =>
      a.localeCompare(b),
    ),
    enumExports: Object.keys(enumsMod).sort((a, b) => a.localeCompare(b)),
  };
}

interface TscDiagnostic {
  file: string;
  line: number;
  code: string;
  message: string;
}

function runTscCheck(
  scratchRoot: string,
  probeDir: string,
  files: Record<string, string>,
): { status: number | null; diagnostics: TscDiagnostic[]; raw: string } {
  rmSync(probeDir, { recursive: true, force: true });
  mkdirSync(probeDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(probeDir, name), content);
  }
  writeFileSync(
    path.join(probeDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          strictNullChecks: true,
          noEmit: true,
          skipLibCheck: true,
          noUnusedLocals: true,
          allowImportingTsExtensions: true,
          typeRoots: [path.join(scratchRoot, "node_modules/@types")],
        },
        include: ["./*.ts"],
      },
      null,
      2,
    ),
  );
  const res = runBin(
    TSC_BIN,
    ["--project", path.join(probeDir, "tsconfig.json"), "--pretty", "false"],
    probeDir,
  );
  const raw = `${res.stdout}\n${res.stderr}`.trim();
  const diagnostics: TscDiagnostic[] = [];
  for (const line of raw.split("\n")) {
    const match = /^(.+?)\((\d+),\d+\): error (TS\d+): (.+)$/.exec(line.trim());
    if (!match) continue;
    diagnostics.push({
      file: path.basename(match[1]),
      line: Number(match[2]),
      code: match[3],
      message: match[4],
    });
  }
  return { status: res.status, diagnostics, raw };
}

function buildPositiveProbeSource(
  clientImportPath: string,
  enumsImportPath: string,
  phase: Phase,
  candidate: Candidate,
  side: Side,
  ownModels: string[],
): string {
  const lines: string[] = [
    `import type { Prisma, PrismaClient } from "${clientImportPath}";`,
    `import { ${side === "shared" ? "SharedRole" : "NetworkJobKind"} } from "${enumsImportPath}";`,
    "",
    "type TxClient = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];",
    "",
    "export async function positiveOwnSideProbes(db: PrismaClient): Promise<void> {",
  ];

  // Metadata-derived positive delegate check for every own model on root client
  for (const model of ownModels) {
    const delegate = lowerFirst(model);
    lines.push(`  void db.${delegate}.findMany();`);
  }

  // Metadata-derived positive delegate check for every own model on transaction client
  lines.push("  await db.$transaction(async (tx: TxClient) => {");
  for (const model of ownModels) {
    const delegate = lowerFirst(model);
    lines.push(`    void tx.${delegate}.findMany();`);
  }
  lines.push("  });");

  if (side === "shared") {
    lines.push(
      "  const role: SharedRole = SharedRole.OWNER;",
      "  const ws = await db.workspace.create({ data: { name: 'w', role } });",
      "  const wsWithChildren = await db.workspace.findUnique({",
      "    where: { id: ws.id },",
      "    include: { tasks: true, competitorChecks: true, delegations: true },",
      "  });",
      "  void wsWithChildren;",
      "  void db.workspaceSummary.findMany({ where: { id: ws.id } });",
      "  void db.competitorCheck.create({",
      "    data: { workspaceId: ws.id, day: '2026-12-01', transactionId: 'tx-1' },",
      "  });",
    );
    if (phase === "current") {
      lines.push(
        "  void db.taskEvent.create({",
        "    data: { workspaceId: ws.id, network: 'mainnet', transactionId: 'tx-1' },",
        "  });",
        "  void db.sokoBotDelegation.create({",
        "    data: { workspaceId: ws.id, network: 'mainnet', jobId: 'job-1' },",
        "  });",
      );
    } else {
      lines.push(
        "  void db.taskEvent.create({",
        "    data: { workspaceId: ws.id, network: 'mainnet' },",
        "  });",
        "  void db.sokoBotDelegation.create({",
        "    data: { workspaceId: ws.id, network: 'mainnet' },",
        "  });",
      );
    }
    lines.push(
      "  const payloadCheck: Prisma.$WorkspacePayload | null = null;",
      "  void payloadCheck;",
    );
  } else {
    lines.push(
      "  const kind: NetworkJobKind = NetworkJobKind.PAID;",
      "  const txRow = await db.transaction.create({ data: { amountCents: 100n } });",
      "  const job = await db.job.create({",
      "    data: { workspaceId: '01950000-0000-7000-8000-000000000001', kind, transactionId: txRow.id },",
      "  });",
      "  void db.job.findMany({ include: { transaction: true, delegationJobs: true } });",
      "  void db.taskEventCharge.create({",
      "    data: { taskEventId: 'ev-1', network: 'mainnet', transactionId: txRow.id },",
      "  });",
      "  void db.taskEventCharge.findMany({ include: { transaction: true } });",
      "  void db.sokoBotDelegationJob.create({",
      "    data: { delegationId: '01950000-0000-7000-8000-000000000002', network: 'mainnet', jobId: job.id },",
      "  });",
      "  void db.sokoBotDelegationJob.findMany({ include: { job: true } });",
      "  const payloadCheck: Prisma.$JobPayload | null = null;",
      "  void payloadCheck;",
    );
    // Candidate 2 retains required crossing scalars in checked CreateInput,
    // allowing crossing scalar ids beside same-side nested relation writes.
    if (candidate === "c2") {
      lines.push(
        "  void db.job.create({",
        "    data: {",
        "      workspaceId: '01950000-0000-7000-8000-000000000001',",
        "      kind,",
        "      transaction: { connect: { id: txRow.id } },",
        "    },",
        "  });",
      );
    }
  }

  lines.push("}", "");
  return lines.join("\n");
}

interface NegativeCaseSpec {
  id: string;
  line: number;
  expectedCodes: string[];
}

function buildNegativeProbeSource(
  clientImportPath: string,
  modelsImportPath: string,
  enumsImportPath: string,
  candidate: Candidate,
  side: Side,
  oppositeModels: string[],
  ownCrossingFields: CrossingRelationEntry[],
): { source: string; cases: NegativeCaseSpec[] } {
  const lines: string[] = [
    `import type { Prisma, PrismaClient } from "${clientImportPath}";`,
    `import type * as Models from "${modelsImportPath}";`,
    `import type * as Enums from "${enumsImportPath}";`,
    "",
    "type TxClient = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];",
    "declare const db: PrismaClient;",
    "declare const tx: TxClient;",
    "void db;",
    "void tx;",
    "",
  ];
  const cases: NegativeCaseSpec[] = [];

  const addCase = (id: string, statement: string, expectedCodes: string[]) => {
    const lineNumber = lines.length + 1;
    lines.push(statement);
    cases.push({ id, line: lineNumber, expectedCodes });
  };

  // 1. Metadata-derived opposite delegates (root & tx) and opposite payload/model types
  for (const model of oppositeModels) {
    const delegate = lowerFirst(model);
    addCase(
      `root-delegate:${model}`,
      `export const neg_root_${model} = db.${delegate}.findMany();`,
      ["TS2339", "TS2551"],
    );
    addCase(
      `tx-delegate:${model}`,
      `export const neg_tx_${model} = tx.${delegate}.findMany();`,
      ["TS2339", "TS2551"],
    );
    addCase(
      `payload:${model}`,
      `export type NegPayload_${model} = Prisma.$${model}Payload;`,
      ["TS2694", "TS2724"],
    );
    addCase(
      `model-type:${model}`,
      `export type NegModel_${model} = Models.${model}Model;`,
      ["TS2694", "TS2724"],
    );
  }

  // 2. Metadata-derived crossing relation field rejection (include, select, where, orderBy, _count, nested create/connect)
  for (const entry of ownCrossingFields) {
    const delegate = lowerFirst(entry.ownerModel);
    const key = `${entry.ownerModel}_${entry.fieldName}`;
    addCase(
      `crossing-include:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_inc_${key} = db.${delegate}.findMany({ include: { ${entry.fieldName}: true } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `crossing-select:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_sel_${key} = db.${delegate}.findMany({ select: { ${entry.fieldName}: true } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `crossing-where:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_whr_${key} = db.${delegate}.findMany({ where: { ${entry.fieldName}: {} } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `crossing-orderBy:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_ord_${key} = db.${delegate}.findMany({ orderBy: { ${entry.fieldName}: { _count: "asc" } } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `crossing-count:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_cnt_${key} = db.${delegate}.findMany({ select: { _count: { select: { ${entry.fieldName}: true } } } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `crossing-tx-include:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_tx_inc_${key} = tx.${delegate}.findMany({ include: { ${entry.fieldName}: true } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    if (!FIXTURE_VIEW_MODELS.has(entry.ownerModel)) {
      // In Candidate 1, @ignore on required Job.workspace strips workspaceId
      // from JobCreateInput, leaving every JobCreateInput field optional; plain
      // db.job.create({ data: { <crossing>: ... } }) therefore compiles without
      // `satisfies` (tested below as a fixed negative control).
      const isC1JobCreateLeak =
        candidate === "c1" && entry.ownerModel === "Job";
      if (!isC1JobCreateLeak) {
        addCase(
          `crossing-nested-connect:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_con_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { connect: { id: "x" } } } });`,
          ["TS2353", "TS2561", "TS2322", "TS2769", "TS2345"],
        );
        addCase(
          `crossing-nested-create:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_crt_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { create: {} } } });`,
          ["TS2353", "TS2561", "TS2322", "TS2769", "TS2345"],
        );
      } else {
        addCase(
          `crossing-nested-connect-satisfies:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_con_sat_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { connect: { id: "x" } } } } satisfies Prisma.JobCreateArgs);`,
          ["TS2353", "TS2561", "TS2322", "TS2769"],
        );
        addCase(
          `crossing-nested-create-satisfies:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_crt_sat_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { create: {} } } } satisfies Prisma.JobCreateArgs);`,
          ["TS2353", "TS2561", "TS2322", "TS2769"],
        );
      }
    }
  }

  // 3. Special cases: opposite enum type in Candidate 2, and CreateInput boundary
  if (candidate === "c2") {
    const oppositeEnum = side === "shared" ? "NetworkJobKind" : "SharedRole";
    addCase(
      `opposite-enum:${oppositeEnum}`,
      `export type NegEnum_${oppositeEnum} = Enums.${oppositeEnum};`,
      ["TS2694"],
    );
    if (side === "network") {
      addCase(
        "c2-missing-required-workspaceId",
        `export const neg_missing_ws = db.job.create({ data: { kind: "PAID" } });`,
        ["TS2322", "TS2769", "TS2345"],
      );
    }
  } else {
    // Keep Enums referenced cleanly when candidate is c1
    const ownEnum = side === "shared" ? "SharedRole" : "NetworkJobKind";
    lines.push(`export type OwnEnumKeep = Enums.${ownEnum};`);
    if (side === "network") {
      // Documented Candidate 1 limitation: @ignore on required relation removes the
      // scalar FK from checked JobCreateInput, so mixing workspaceId with a same-side
      // nested connect fails compilation.
      addCase(
        "c1-ignored-required-relation-mixed-create",
        `export const neg_c1_mix = db.job.create({ data: { workspaceId: "01950000-0000-7000-8000-000000000001", transaction: { connect: { id: "tx-1" } } } });`,
        ["TS2322", "TS2353", "TS2769"],
      );
    }
  }

  lines.push("");
  return { source: lines.join("\n"), cases };
}

describe("52-1: restricted Prisma client fixture and compiler proof", () => {
  let scratchRoot = "";
  let activeGeneratedBefore: { files: Map<string, string>; treeDigest: string };

  beforeAll(() => {
    activeGeneratedBefore = hashDirectory(ACTIVE_GENERATED_DIR);
    scratchRoot = mkdtempSync(
      path.join(os.tmpdir(), "sokosumi-prisma-subsets-"),
    );
    symlinkSync(
      path.join(PACKAGE_ROOT, "node_modules"),
      path.join(scratchRoot, "node_modules"),
    );
  });

  afterAll(() => {
    if (scratchRoot && existsSync(scratchRoot)) {
      rmSync(scratchRoot, { recursive: true, force: true });
    }
  });

  describe("fresh real schema metadata inventory", () => {
    it("pins Prisma CLI, client, and adapter to 7.10.1 and accounts for all schema files", () => {
      expect(packageJson.devDependencies.prisma).toBe("7.10.1");
      expect(packageJson.dependencies["@prisma/client"]).toBe("7.10.1");
      expect(packageJson.dependencies["@prisma/adapter-pg"]).toBe("7.10.1");

      const schemaFiles = readdirSync(REAL_PRISMA_DIR)
        .filter((name) => name.endsWith(".prisma"))
        .sort((a, b) => a.localeCompare(b));
      expect(schemaFiles.length).toBeGreaterThan(0);
      expect(schemaFiles).toContain("schema.prisma");
      for (const file of schemaFiles) {
        expect(
          readFileSync(path.join(REAL_PRISMA_DIR, file), "utf8").length,
        ).toBeGreaterThan(0);
      }
    });

    it("matches freshly generated metadata to network-tables.json and inventories every crossing relation and enum", () => {
      const client = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: "postgresql://127.0.0.1:1/none",
        }),
      }) as unknown as {
        _runtimeDataModel: { models: Record<string, RuntimeModel> };
      };
      const dataModel = client._runtimeDataModel.models;
      const networkSet = new Set(Object.keys(networkTables.network));
      const sharedSet = new Set(Object.keys(networkTables.shared));
      const expectedUnion = [...networkSet, ...sharedSet].sort((a, b) =>
        a.localeCompare(b),
      );

      expect(Object.keys(dataModel).sort((a, b) => a.localeCompare(b))).toEqual(
        expectedUnion,
      );
      expect(
        Object.values(Prisma.ModelName).sort((a, b) => a.localeCompare(b)),
      ).toEqual(expectedUnion);

      const crossing = extractCrossingRelations(dataModel, (model) =>
        networkSet.has(model) ? "network" : "shared",
      );
      expect(crossing.length).toBeGreaterThan(0);

      const networkToShared = crossing.filter((c) => c.ownerSide === "network");
      const sharedToNetwork = crossing.filter((c) => c.ownerSide === "shared");
      expect(networkToShared.length).toBe(sharedToNetwork.length);

      const netRelNames = networkToShared
        .map((c) => c.relationName)
        .sort((a, b) => String(a).localeCompare(String(b)));
      const sharedRelNames = sharedToNetwork
        .map((c) => c.relationName)
        .sort((a, b) => String(a).localeCompare(String(b)));
      expect(netRelNames).toEqual(sharedRelNames);

      // Verify both kept crossing relations and pre-retirement old scalar relations appear.
      const keys = new Set(
        crossing.map((c) => `${c.ownerModel}.${c.fieldName}`),
      );
      for (const required of [
        "Job.workspace",
        "TaskEventCharge.taskEvent",
        "SokoBotDelegationJob.delegation",
        "CompetitorCheck.transaction",
        "TaskEvent.transaction",
        "SokoBotDelegation.job",
      ]) {
        expect(
          keys.has(required),
          `missing crossing relation ${required}`,
        ).toBe(true);
      }

      // Enum users derived strictly from runtime metadata.
      const enumSides = new Map<string, Set<Side>>();
      for (const [modelName, model] of Object.entries(dataModel)) {
        const side: Side = networkSet.has(modelName) ? "network" : "shared";
        for (const field of model.fields) {
          if (field.kind !== "enum") continue;
          enumSides.set(
            field.type,
            (enumSides.get(field.type) ?? new Set<Side>()).add(side),
          );
        }
      }
      const sharedAcrossBoth = [...enumSides.entries()]
        .filter(([, sides]) => sides.size > 1)
        .map(([name]) => name);
      expect(sharedAcrossBoth).toEqual([]);
      const discoveredNetworkEnums = [...enumSides.entries()]
        .filter(([, sides]) => sides.has("network"))
        .map(([name]) => name)
        .sort((a, b) => a.localeCompare(b));
      expect(discoveredNetworkEnums).toEqual(
        [...networkTables.networkEnums].sort((a, b) => a.localeCompare(b)),
      );
    });
  });

  describe("Prisma controls, union links, and config path resolution", () => {
    it("rejects unmodified split subsets that retain crossing relation fields", () => {
      const workDir = path.join(scratchRoot, "control-unmodified-split");
      mkdirSync(path.join(workDir, "shared-raw"), { recursive: true });
      mkdirSync(path.join(workDir, "network-raw"), { recursive: true });

      writeFileSync(
        path.join(workDir, "shared-raw/header.prisma"),
        renderTemplate("headers/side-header.prisma", {
          __OUTPUT__: "../gen-shared",
        }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-shared.prisma"),
        path.join(workDir, "shared-raw/models.prisma"),
      );
      writeFileSync(
        path.join(workDir, "shared.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "shared-raw",
        }),
      );

      writeFileSync(
        path.join(workDir, "network-raw/header.prisma"),
        renderTemplate("headers/side-header.prisma", {
          __OUTPUT__: "../gen-network",
        }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-network.prisma"),
        path.join(workDir, "network-raw/models.prisma"),
      );
      writeFileSync(
        path.join(workDir, "network.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "network-raw",
        }),
      );

      const sharedRes = runBin(
        PRISMA_BIN,
        ["validate", "--config", "shared.config.ts"],
        workDir,
      );
      expect(sharedRes.status).not.toBe(0);
      expect(`${sharedRes.stdout}\n${sharedRes.stderr}`).toContain("Job");

      const networkRes = runBin(
        PRISMA_BIN,
        ["validate", "--config", "network.config.ts"],
        workDir,
      );
      expect(networkRes.status).not.toBe(0);
      expect(`${networkRes.stdout}\n${networkRes.stderr}`).toContain(
        "Workspace",
      );
    });

    it("emits the full model set in both outputs when one combined schema declares two client generators", async () => {
      const workDir = path.join(scratchRoot, "control-two-generators");
      mkdirSync(path.join(workDir, "schema"), { recursive: true });

      writeFileSync(
        path.join(workDir, "schema/header.prisma"),
        renderTemplate("headers/two-generators-header.prisma", {
          __SHARED_OUTPUT__: "../gen-shared",
          __NETWORK_OUTPUT__: "../gen-network",
        }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-shared.prisma"),
        path.join(workDir, "schema/shared.prisma"),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-network.prisma"),
        path.join(workDir, "schema/network.prisma"),
      );
      writeFileSync(
        path.join(workDir, "prisma.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "schema",
        }),
      );

      const genRes = runBin(
        PRISMA_BIN,
        ["generate", "--no-hints", "--config", "prisma.config.ts"],
        workDir,
      );
      expect(genRes.status, genRes.stderr).toBe(0);

      const expectedAll = Object.keys(FIXTURE_SIDE_BY_MODEL).sort((a, b) =>
        a.localeCompare(b),
      );
      const sharedMeta = await readGeneratedMetadata(
        path.join(workDir, "gen-shared"),
      );
      const networkMeta = await readGeneratedMetadata(
        path.join(workDir, "gen-network"),
      );
      expect(sharedMeta.modelNames).toEqual(expectedAll);
      expect(networkMeta.modelNames).toEqual(expectedAll);
    }, 30_000);

    it("validates linked union ownership, rejects broken/escaping links and duplicate headers, and resolves --config from another cwd", async () => {
      const workDir = path.join(scratchRoot, "links-and-config");
      const sourcesShared = path.join(workDir, "sources/shared");
      const sourcesNetwork = path.join(workDir, "sources/network");
      const unionDir = path.join(workDir, "union");
      const copiedDir = path.join(workDir, "copied");
      const otherCwd = path.join(workDir, "other-cwd");
      mkdirSync(sourcesShared, { recursive: true });
      mkdirSync(sourcesNetwork, { recursive: true });
      mkdirSync(unionDir, { recursive: true });
      mkdirSync(copiedDir, { recursive: true });
      mkdirSync(otherCwd, { recursive: true });

      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-shared.prisma"),
        path.join(sourcesShared, "shared.prisma"),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-network.prisma"),
        path.join(sourcesNetwork, "network.prisma"),
      );

      writeFileSync(
        path.join(unionDir, "header.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen-union",
        }),
      );
      symlinkSync(
        path.join(sourcesShared, "shared.prisma"),
        path.join(unionDir, "shared.prisma"),
      );
      symlinkSync(
        path.join(sourcesNetwork, "network.prisma"),
        path.join(unionDir, "network.prisma"),
      );

      writeFileSync(
        path.join(copiedDir, "header.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen-copied",
        }),
      );
      cpSync(
        path.join(sourcesShared, "shared.prisma"),
        path.join(copiedDir, "shared.prisma"),
      );
      cpSync(
        path.join(sourcesNetwork, "network.prisma"),
        path.join(copiedDir, "network.prisma"),
      );

      const genConfigPath = path.join(workDir, "union.config.ts");
      const genConfigText = renderTemplate(
        "configs/generate-only.config.ts.txt",
        {
          __SCHEMA_PATH__: "union",
        },
      );
      writeFileSync(genConfigPath, genConfigText);
      expect(genConfigText).not.toContain("migrations");

      // Link ownership check passes on valid symlinks.
      expect(
        validateUnionLinks(unionDir, [sourcesShared, sourcesNetwork]),
      ).toEqual({ ok: true, errors: [] });

      // Relative --config from a different working directory resolves union schema and generates.
      const relConfig = path.relative(otherCwd, genConfigPath);
      const valRes = runBin(
        PRISMA_BIN,
        ["validate", "--config", relConfig],
        otherCwd,
      );
      expect(valRes.status, valRes.stderr).toBe(0);

      const genRes = runBin(
        PRISMA_BIN,
        ["generate", "--no-hints", "--config", relConfig],
        otherCwd,
      );
      expect(genRes.status, genRes.stderr).toBe(0);

      const unionMeta = await readGeneratedMetadata(
        path.join(workDir, "gen-union"),
      );
      expect(unionMeta.modelNames).toEqual(
        Object.keys(FIXTURE_SIDE_BY_MODEL).sort((a, b) => a.localeCompare(b)),
      );

      // Source-to-source diff between copied combined fixture and linked union is empty.
      const diffRes = runBin(
        PRISMA_BIN,
        [
          "migrate",
          "diff",
          "--config",
          "union.config.ts",
          "--from-schema",
          "copied",
          "--to-schema",
          "union",
          "--exit-code",
        ],
        workDir,
      );
      expect(diffRes.status, `${diffRes.stdout}\n${diffRes.stderr}`).toBe(0);

      // Broken symlink is rejected by link validation and Prisma validation.
      const brokenUnion = path.join(workDir, "broken-union");
      mkdirSync(brokenUnion, { recursive: true });
      writeFileSync(
        path.join(brokenUnion, "header.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen-broken",
        }),
      );
      symlinkSync(
        path.join(sourcesShared, "missing.prisma"),
        path.join(brokenUnion, "shared.prisma"),
      );
      const brokenCheck = validateUnionLinks(brokenUnion, [
        sourcesShared,
        sourcesNetwork,
      ]);
      expect(brokenCheck.ok).toBe(false);
      expect(brokenCheck.errors[0]).toContain("broken symlink");
      writeFileSync(
        path.join(workDir, "broken.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "broken-union",
        }),
      );
      const brokenPrismaRes = runBin(
        PRISMA_BIN,
        ["validate", "--config", "broken.config.ts"],
        workDir,
      );
      expect(brokenPrismaRes.status).not.toBe(0);

      // Escaping symlink outside owned roots is rejected.
      const outsideFile = path.join(workDir, "outside.prisma");
      writeFileSync(outsideFile, "// outside owned root\n");
      const escapeUnion = path.join(workDir, "escape-union");
      mkdirSync(escapeUnion, { recursive: true });
      symlinkSync(outsideFile, path.join(escapeUnion, "outside.prisma"));
      const escapeCheck = validateUnionLinks(escapeUnion, [
        sourcesShared,
        sourcesNetwork,
      ]);
      expect(escapeCheck.ok).toBe(false);
      expect(escapeCheck.errors[0]).toContain("escapes owned source roots");

      // Duplicate header in union is rejected by Prisma validation.
      const dupHeaderUnion = path.join(workDir, "dup-header-union");
      mkdirSync(dupHeaderUnion, { recursive: true });
      writeFileSync(
        path.join(dupHeaderUnion, "header-1.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen-dup-1",
        }),
      );
      writeFileSync(
        path.join(dupHeaderUnion, "header-2.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen-dup-2",
        }),
      );
      symlinkSync(
        path.join(sourcesShared, "shared.prisma"),
        path.join(dupHeaderUnion, "shared.prisma"),
      );
      symlinkSync(
        path.join(sourcesNetwork, "network.prisma"),
        path.join(dupHeaderUnion, "network.prisma"),
      );
      writeFileSync(
        path.join(workDir, "dup.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "dup-header-union",
        }),
      );
      const dupRes = runBin(
        PRISMA_BIN,
        ["validate", "--config", "dup.config.ts"],
        workDir,
      );
      expect(dupRes.status).not.toBe(0);
    }, 30_000);
  });

  describe.each<Phase>(["current", "retired"])(
    "restricted client candidates (%s phase)",
    (phase) => {
      let phaseCanonicalModels: Record<string, RuntimeModel> = {};
      let phaseCrossing: CrossingRelationEntry[] = [];

      beforeAll(async () => {
        const canonDir = path.join(scratchRoot, `canon-${phase}`);
        mkdirSync(path.join(canonDir, "schema"), { recursive: true });
        writeFileSync(
          path.join(canonDir, "schema/header.prisma"),
          renderTemplate("headers/combined-header.prisma", {
            __OUTPUT__: "../gen-canon",
          }),
        );
        cpSync(
          path.join(FIXTURES_ROOT, `${phase}/canonical-shared.prisma`),
          path.join(canonDir, "schema/shared.prisma"),
        );
        cpSync(
          path.join(FIXTURES_ROOT, `${phase}/canonical-network.prisma`),
          path.join(canonDir, "schema/network.prisma"),
        );
        writeFileSync(
          path.join(canonDir, "prisma.config.ts"),
          renderTemplate("configs/generate-only.config.ts.txt", {
            __SCHEMA_PATH__: "schema",
          }),
        );
        const genRes = runBin(
          PRISMA_BIN,
          ["generate", "--no-hints", "--config", "prisma.config.ts"],
          canonDir,
        );
        expect(genRes.status, genRes.stderr).toBe(0);
        const meta = await readGeneratedMetadata(
          path.join(canonDir, "gen-canon"),
        );
        phaseCanonicalModels = meta.models;
        phaseCrossing = extractCrossingRelations(
          phaseCanonicalModels,
          (model) => FIXTURE_SIDE_BY_MODEL[model],
        );
      }, 30_000);

      it.each<Candidate>(["c1", "c2"])(
        "proves API/type isolation, enum boundary, and metadata-derived compiler completeness for %s",
        async (candidate) => {
          const allModels = Object.keys(phaseCanonicalModels).sort((a, b) =>
            a.localeCompare(b),
          );
          const coveredModels = new Set<string>();
          const coveredCrossing = new Set<string>();

          for (const side of ["shared", "network"] as const) {
            const ownModels = allModels.filter(
              (m) => FIXTURE_SIDE_BY_MODEL[m] === side,
            );
            const oppositeModels = allModels.filter(
              (m) => FIXTURE_SIDE_BY_MODEL[m] !== side,
            );
            const ownCrossing = phaseCrossing.filter(
              (c) => c.ownerSide === side,
            );

            const workDir = path.join(
              scratchRoot,
              `cand-${phase}-${candidate}-${side}`,
            );
            mkdirSync(path.join(workDir, "schema"), { recursive: true });
            writeFileSync(
              path.join(workDir, "schema/header.prisma"),
              renderTemplate("headers/side-header.prisma", {
                __OUTPUT__: "../gen",
              }),
            );
            cpSync(
              path.join(FIXTURES_ROOT, `${phase}/${candidate}-${side}.prisma`),
              path.join(workDir, "schema/models.prisma"),
            );
            writeFileSync(
              path.join(workDir, "prisma.config.ts"),
              renderTemplate("configs/generate-only.config.ts.txt", {
                __SCHEMA_PATH__: "schema",
              }),
            );

            const valRes = runBin(
              PRISMA_BIN,
              ["validate", "--config", "prisma.config.ts"],
              workDir,
            );
            expect(valRes.status, valRes.stderr).toBe(0);

            const genRes = runBin(
              PRISMA_BIN,
              ["generate", "--no-hints", "--config", "prisma.config.ts"],
              workDir,
            );
            expect(genRes.status, genRes.stderr).toBe(0);

            const genDir = path.join(workDir, "gen");
            const meta = await readGeneratedMetadata(genDir);
            expect(meta.modelNames).toEqual(ownModels);

            // Enum boundary verdict:
            // Candidate 1 (@@ignore) leaks opposite-side enums into enums.ts (fixed negative control).
            // Candidate 2 (true subset) exposes only own-side enums.
            if (candidate === "c1") {
              expect(meta.enumExports).toEqual([
                "NetworkJobKind",
                "SharedRole",
              ]);
            } else {
              expect(meta.enumExports).toEqual(
                side === "shared" ? ["SharedRole"] : ["NetworkJobKind"],
              );
            }

            // Positive compile probe: zero diagnostics allowed.
            const positiveDir = path.join(workDir, "tsc-positive");
            const positiveSource = buildPositiveProbeSource(
              "../gen/client.ts",
              "../gen/enums.ts",
              phase,
              candidate,
              side,
              ownModels,
            );
            const posCheck = runTscCheck(scratchRoot, positiveDir, {
              "positive.ts": positiveSource,
            });
            expect(posCheck.status, posCheck.raw).toBe(0);
            expect(posCheck.diagnostics, posCheck.raw).toEqual([]);

            // Negative compile probe: every negative case must fail with its
            // intended member/type error and never an unresolved import/name.
            const negativeDir = path.join(workDir, "tsc-negative");
            const { source: negativeSource, cases } = buildNegativeProbeSource(
              "../gen/client.ts",
              "../gen/models.ts",
              "../gen/enums.ts",
              candidate,
              side,
              oppositeModels,
              ownCrossing,
            );
            const negCheck = runTscCheck(scratchRoot, negativeDir, {
              "negative.ts": negativeSource,
            });
            expect(negCheck.status).not.toBe(0);

            const forbiddenCodes = new Set(["TS2307", "TS2304", "TS6133"]);
            const forbiddenHits = negCheck.diagnostics.filter(
              (d) => forbiddenCodes.has(d.code) || d.code.startsWith("TS1"),
            );
            expect(forbiddenHits, negCheck.raw).toEqual([]);

            const diagnosticsByLine = new Map<number, TscDiagnostic[]>();
            for (const diag of negCheck.diagnostics) {
              const list = diagnosticsByLine.get(diag.line) ?? [];
              list.push(diag);
              diagnosticsByLine.set(diag.line, list);
            }

            const expectedLines = new Set(cases.map((c) => c.line));
            for (const spec of cases) {
              const lineDiags = diagnosticsByLine.get(spec.line) ?? [];
              expect(
                lineDiags.length,
                `expected compile diagnostic for ${phase}/${candidate}/${side}/${spec.id}\n${negCheck.raw}`,
              ).toBeGreaterThan(0);
              const matched = lineDiags.some((d) =>
                spec.expectedCodes.includes(d.code),
              );
              expect(
                matched,
                `unexpected diagnostic codes for ${spec.id}: ${JSON.stringify(lineDiags)}`,
              ).toBe(true);
            }

            const unexpectedLines = [...diagnosticsByLine.keys()].filter(
              (line) => !expectedLines.has(line),
            );
            expect(unexpectedLines, negCheck.raw).toEqual([]);

            // Fixed negative control for Candidate 1 on Network: @ignore on
            // required Job.workspace makes JobCreateInput all-optional, so an
            // unannotated crossing nested write on db.job.create compiles with
            // zero TypeScript diagnostics.
            if (candidate === "c1" && side === "network") {
              const c1LeakDir = path.join(workDir, "tsc-c1-job-create-leak");
              const c1LeakCheck = runTscCheck(scratchRoot, c1LeakDir, {
                "leak.ts": [
                  `import type { PrismaClient } from "../gen/client.ts";`,
                  "declare const db: PrismaClient;",
                  `export const leakedConnect = db.job.create({ data: { workspace: { connect: { id: "x" } } } });`,
                  `export const leakedEmpty = db.job.create({ data: {} });`,
                  "",
                ].join("\n"),
              });
              expect(c1LeakCheck.status, c1LeakCheck.raw).toBe(0);
              expect(c1LeakCheck.diagnostics, c1LeakCheck.raw).toEqual([]);
            }

            for (const m of ownModels) coveredModels.add(m);
            for (const c of ownCrossing) {
              coveredCrossing.add(`${c.ownerModel}.${c.fieldName}`);
            }
          }

          // Completeness guard derived from canonical metadata.
          expect([...coveredModels].sort((a, b) => a.localeCompare(b))).toEqual(
            allModels,
          );
          expect(
            [...coveredCrossing].sort((a, b) => a.localeCompare(b)),
          ).toEqual(
            phaseCrossing
              .map((c) => `${c.ownerModel}.${c.fieldName}`)
              .sort((a, b) => a.localeCompare(b)),
          );
        },
        45_000,
      );
    },
  );

  describe("strict generated-byte isolation on side-only edits", () => {
    function generateSideOutput(
      dirName: string,
      schemaContent: string,
    ): { files: Map<string, string>; treeDigest: string } {
      const workDir = path.join(scratchRoot, dirName);
      mkdirSync(path.join(workDir, "schema"), { recursive: true });
      writeFileSync(
        path.join(workDir, "schema/header.prisma"),
        renderTemplate("headers/side-header.prisma", { __OUTPUT__: "../gen" }),
      );
      writeFileSync(path.join(workDir, "schema/models.prisma"), schemaContent);
      writeFileSync(
        path.join(workDir, "prisma.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "schema",
        }),
      );
      const genRes = runBin(
        PRISMA_BIN,
        ["generate", "--no-hints", "--config", "prisma.config.ts"],
        workDir,
      );
      expect(genRes.status, genRes.stderr).toBe(0);
      return hashDirectory(path.join(workDir, "gen"));
    }

    function addFieldToModel(
      schema: string,
      modelName: string,
      fieldLine: string,
    ): string {
      const marker = `model ${modelName} {\n`;
      expect(schema).toContain(marker);
      return schema.replace(marker, `${marker}  ${fieldLine}\n`);
    }

    it("records strict byte isolation as NO for Candidate 1 (@@ignore embeds opposite models in internal/class.ts)", () => {
      const baseShared = readFileSync(
        path.join(FIXTURES_ROOT, "current/c1-shared.prisma"),
        "utf8",
      );
      const baseNetwork = readFileSync(
        path.join(FIXTURES_ROOT, "current/c1-network.prisma"),
        "utf8",
      );

      const sharedBaseHash = generateSideOutput(
        "iso-c1-shared-base",
        baseShared,
      );
      const networkBaseHash = generateSideOutput(
        "iso-c1-network-base",
        baseNetwork,
      );

      // Edit 1: add optional scalar to shared Workspace -> Network C1 client bytes still change.
      const networkAfterSharedEdit = generateSideOutput(
        "iso-c1-network-after-shared-edit",
        addFieldToModel(baseNetwork, "Workspace", "sharedNote String?"),
      );
      expect(
        diffFileMaps(networkBaseHash.files, networkAfterSharedEdit.files),
      ).toEqual(["internal/class.ts"]);

      // Edit 2: add optional scalar to Network Job -> Shared C1 client bytes still change.
      const sharedAfterNetworkEdit = generateSideOutput(
        "iso-c1-shared-after-network-edit",
        addFieldToModel(baseShared, "Job", "networkNote String?"),
      );
      expect(
        diffFileMaps(sharedBaseHash.files, sharedAfterNetworkEdit.files),
      ).toEqual(["internal/class.ts"]);
    }, 30_000);

    it("proves strict byte isolation as YES for Candidate 2 (zero bytes change on opposite-side edit)", () => {
      const baseShared = readFileSync(
        path.join(FIXTURES_ROOT, "current/c2-shared.prisma"),
        "utf8",
      );
      const baseNetwork = readFileSync(
        path.join(FIXTURES_ROOT, "current/c2-network.prisma"),
        "utf8",
      );

      const sharedBaseHash = generateSideOutput(
        "iso-c2-shared-base",
        baseShared,
      );
      const networkBaseHash = generateSideOutput(
        "iso-c2-network-base",
        baseNetwork,
      );

      // Edit 1: shared-only edit changes shared output and leaves network output byte-identical.
      const sharedAfterSharedEdit = generateSideOutput(
        "iso-c2-shared-after-shared-edit",
        addFieldToModel(baseShared, "Workspace", "sharedNote String?"),
      );
      const networkAfterSharedEdit = generateSideOutput(
        "iso-c2-network-after-shared-edit",
        baseNetwork,
      );
      expect(
        diffFileMaps(sharedBaseHash.files, sharedAfterSharedEdit.files).length,
      ).toBeGreaterThan(0);
      expect(
        diffFileMaps(networkBaseHash.files, networkAfterSharedEdit.files),
      ).toEqual([]);
      expect(networkAfterSharedEdit.treeDigest).toBe(
        networkBaseHash.treeDigest,
      );

      // Edit 2: network-only edit changes network output and leaves shared output byte-identical.
      const networkAfterNetworkEdit = generateSideOutput(
        "iso-c2-network-after-network-edit",
        addFieldToModel(baseNetwork, "Job", "networkNote String?"),
      );
      const sharedAfterNetworkEdit = generateSideOutput(
        "iso-c2-shared-after-network-edit",
        baseShared,
      );
      expect(
        diffFileMaps(networkBaseHash.files, networkAfterNetworkEdit.files)
          .length,
      ).toBeGreaterThan(0);
      expect(
        diffFileMaps(sharedBaseHash.files, sharedAfterNetworkEdit.files),
      ).toEqual([]);
      expect(sharedAfterNetworkEdit.treeDigest).toBe(sharedBaseHash.treeDigest);
    }, 30_000);
  });

  describe("interrupted generation and active release preservation", () => {
    it("marks an interrupted generation child as INCOMPLETE and succeeds only on a fresh private output directory", async () => {
      const workDir = path.join(scratchRoot, "interrupted-gen");
      mkdirSync(path.join(workDir, "schema"), { recursive: true });
      writeFileSync(
        path.join(workDir, "schema/header.prisma"),
        renderTemplate("headers/side-header.prisma", {
          __OUTPUT__: "../gen-interrupted",
        }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/c2-shared.prisma"),
        path.join(workDir, "schema/models.prisma"),
      );
      writeFileSync(
        path.join(workDir, "prisma.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "schema",
        }),
      );

      const child = spawn(
        PRISMA_BIN,
        ["generate", "--no-hints", "--config", "prisma.config.ts"],
        { cwd: workDir, stdio: "ignore" },
      );
      expect(child.pid).toBeDefined();
      const interruptedVerdict = await new Promise<{
        verdict: "PASS" | "INCOMPLETE";
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolve) => {
        child.once("exit", (code, signal) => {
          resolve({
            verdict: code === 0 && signal === null ? "PASS" : "INCOMPLETE",
            code,
            signal,
          });
        });
        // Terminate deterministically by PID before completion.
        process.kill(child.pid as number, "SIGKILL");
      });

      expect(interruptedVerdict.verdict).toBe("INCOMPLETE");
      expect(interruptedVerdict.signal).toBe("SIGKILL");

      // Next clean run starts in a fresh private output directory.
      const cleanDir = path.join(scratchRoot, "clean-after-interrupt");
      mkdirSync(path.join(cleanDir, "schema"), { recursive: true });
      writeFileSync(
        path.join(cleanDir, "schema/header.prisma"),
        renderTemplate("headers/side-header.prisma", { __OUTPUT__: "../gen" }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/c2-shared.prisma"),
        path.join(cleanDir, "schema/models.prisma"),
      );
      writeFileSync(
        path.join(cleanDir, "prisma.config.ts"),
        renderTemplate("configs/generate-only.config.ts.txt", {
          __SCHEMA_PATH__: "schema",
        }),
      );
      const cleanRes = runBin(
        PRISMA_BIN,
        ["generate", "--no-hints", "--config", "prisma.config.ts"],
        cleanDir,
      );
      expect(cleanRes.status, cleanRes.stderr).toBe(0);
      expect(existsSync(path.join(cleanDir, "gen/client.ts"))).toBe(true);
    }, 30_000);

    it("leaves the active generated Prisma client byte-identical", () => {
      const activeGeneratedAfter = hashDirectory(ACTIVE_GENERATED_DIR);
      expect(
        diffFileMaps(activeGeneratedBefore.files, activeGeneratedAfter.files),
      ).toEqual([]);
      expect(activeGeneratedAfter.treeDigest).toBe(
        activeGeneratedBefore.treeDigest,
      );
    });
  });
});
