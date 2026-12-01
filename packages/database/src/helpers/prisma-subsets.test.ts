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
import expectedRealCrossingFks from "./__fixtures__/prisma-subsets/real-crossing-fks.json" with {
  type: "json",
};

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..");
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

interface DmmfField {
  name: string;
  dbName?: string | null;
  kind: string;
  type: string;
  isRequired: boolean;
  isList: boolean;
  relationName?: string;
  relationFromFields?: string[];
  relationToFields?: string[];
  relationOnDelete?: string;
  relationOnUpdate?: string;
}

interface DmmfModel {
  name: string;
  dbName: string | null;
  fields: DmmfField[];
}

interface DmmfDatamodel {
  models: DmmfModel[];
  enums: { name: string }[];
}

interface CrossingForeignKeyEntry {
  direction: `${Side} -> ${Side}`;
  constraintName: string;
  ownerModel: string;
  fieldName: string;
  sourceTable: string;
  sourceColumns: string[];
  notNull: boolean[];
  targetModel: string;
  targetTable: string;
  targetColumns: string[];
  onDelete: string;
  onUpdate: string;
  status: "kept" | "retires in 54-7" | "retires in 54-13";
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

function normalizeReferentialAction(
  action: string | undefined,
  fallback: "Restrict" | "SetNull" | "Cascade",
): string {
  const value = action ?? fallback;
  const mapping: Record<string, string> = {
    Cascade: "CASCADE",
    Restrict: "RESTRICT",
    SetNull: "SET NULL",
    NoAction: "NO ACTION",
    SetDefault: "SET DEFAULT",
  };
  return mapping[value] ?? value;
}

function retirementStatus(
  ownerModel: string,
  fieldName: string,
): CrossingForeignKeyEntry["status"] {
  if (ownerModel === "TaskEvent" && fieldName === "transaction") {
    return "retires in 54-7";
  }
  if (ownerModel === "SokoBotDelegation" && fieldName === "job") {
    return "retires in 54-13";
  }
  return "kept";
}

function extractCrossingRelationsFromDmmf(
  models: DmmfModel[],
  sideOf: (modelName: string) => Side,
): CrossingRelationEntry[] {
  const runtimeLike: Record<string, RuntimeModel> = {};
  for (const model of models) {
    runtimeLike[model.name] = {
      dbName: model.dbName,
      fields: model.fields.map((f) => ({
        name: f.name,
        kind: f.kind,
        type: f.type,
        isList: f.isList,
        relationName: f.relationName,
      })),
    };
  }
  return extractCrossingRelations(runtimeLike, sideOf);
}

function extractCrossingForeignKeysFromDmmf(
  models: DmmfModel[],
  sideOf: (modelName: string) => Side,
): CrossingForeignKeyEntry[] {
  const modelByName = new Map(models.map((m) => [m.name, m]));
  const fks: CrossingForeignKeyEntry[] = [];

  for (const model of models) {
    const ownerSide = sideOf(model.name);
    for (const field of model.fields) {
      if (
        field.kind !== "object" ||
        !field.relationFromFields ||
        field.relationFromFields.length === 0
      ) {
        continue;
      }
      const targetSide = sideOf(field.type);
      if (ownerSide === targetSide) continue;

      const targetModel = modelByName.get(field.type);
      if (!targetModel) {
        throw new Error(`missing target model ${field.type} in DMMF`);
      }
      const sourceTable = model.dbName ?? model.name;
      const fromCols = field.relationFromFields.map((scalarName) => {
        const scalar = model.fields.find((f) => f.name === scalarName);
        if (!scalar) {
          throw new Error(`missing scalar ${model.name}.${scalarName} in DMMF`);
        }
        return {
          name: scalar.dbName ?? scalar.name,
          notNull: scalar.isRequired,
        };
      });
      const toCols = (field.relationToFields ?? []).map((scalarName) => {
        const scalar = targetModel.fields.find((f) => f.name === scalarName);
        if (!scalar) {
          throw new Error(
            `missing target scalar ${targetModel.name}.${scalarName} in DMMF`,
          );
        }
        return scalar.dbName ?? scalar.name;
      });
      const defaultDelete = fromCols.some((c) => c.notNull)
        ? "Restrict"
        : "SetNull";
      fks.push({
        direction: `${ownerSide} -> ${targetSide}`,
        constraintName: `${sourceTable}_${fromCols.map((c) => c.name).join("_")}_fkey`,
        ownerModel: model.name,
        fieldName: field.name,
        sourceTable,
        sourceColumns: fromCols.map((c) => c.name),
        notNull: fromCols.map((c) => c.notNull),
        targetModel: targetModel.name,
        targetTable: targetModel.dbName ?? targetModel.name,
        targetColumns: toCols,
        onDelete: normalizeReferentialAction(
          field.relationOnDelete,
          defaultDelete,
        ),
        onUpdate: normalizeReferentialAction(field.relationOnUpdate, "Cascade"),
        status: retirementStatus(model.name, field.name),
      });
    }
  }

  return fks.sort((a, b) =>
    `${a.direction}:${a.sourceTable}:${a.sourceColumns.join(",")}`.localeCompare(
      `${b.direction}:${b.sourceTable}:${b.sourceColumns.join(",")}`,
    ),
  );
}

function deriveAndValidateCrossingInventory(
  dmmf: DmmfDatamodel,
  runtimeModels: Record<string, RuntimeModel>,
  sideOf: (modelName: string) => Side,
): {
  crossingRelations: CrossingRelationEntry[];
  crossingForeignKeys: CrossingForeignKeyEntry[];
  keptForeignKeys: CrossingForeignKeyEntry[];
} {
  const runtimeCrossing = extractCrossingRelations(runtimeModels, sideOf);
  const dmmfCrossing = extractCrossingRelationsFromDmmf(dmmf.models, sideOf);
  if (JSON.stringify(runtimeCrossing) !== JSON.stringify(dmmfCrossing)) {
    throw new Error(
      `crossing relation mismatch between runtime metadata (${runtimeCrossing.length}) and DMMF (${dmmfCrossing.length})`,
    );
  }
  const crossingForeignKeys = extractCrossingForeignKeysFromDmmf(
    dmmf.models,
    sideOf,
  );
  if (crossingForeignKeys.length * 2 !== dmmfCrossing.length) {
    throw new Error(
      `expected exactly one FK per crossing relation pair: got ${crossingForeignKeys.length} FKs for ${dmmfCrossing.length} crossing fields`,
    );
  }
  const keptForeignKeys = crossingForeignKeys.filter(
    (fk) => fk.status === "kept",
  );
  return {
    crossingRelations: dmmfCrossing,
    crossingForeignKeys,
    keptForeignKeys,
  };
}

const DMMF_GENERATOR_SCRIPT = `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "getManifest") {
    process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { manifest: { prettyName: "dmmfDump" } } }) + "\\n");
  } else if (req.method === "generate") {
    fs.writeFileSync("dmmf.json", JSON.stringify(req.params.dmmf.datamodel));
    process.stderr.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: null }) + "\\n");
    process.exit(0);
  }
});
`;

function generateFreshClientAndDmmf(
  workDir: string,
  schemaSourceDir: string,
  headerFileName: string,
): { clientDir: string; dmmf: DmmfDatamodel } {
  const schemaDir = path.join(workDir, "prisma");
  mkdirSync(schemaDir, { recursive: true });
  const dumpScriptPath = path.join(workDir, "dump-dmmf.mjs");
  writeFileSync(dumpScriptPath, DMMF_GENERATOR_SCRIPT);

  for (const fileName of readdirSync(schemaSourceDir)) {
    if (!fileName.endsWith(".prisma")) continue;
    let content = readFileSync(path.join(schemaSourceDir, fileName), "utf8");
    if (fileName === headerFileName) {
      content = content.replace(/output\s*=\s*"[^"]+"/, 'output = "../gen"');
      content += `\ngenerator dmmfDump {\n  provider = "node ${dumpScriptPath}"\n  output = "../dmmf-out"\n}\n`;
    }
    writeFileSync(path.join(schemaDir, fileName), content);
  }

  writeFileSync(
    path.join(workDir, "prisma.config.ts"),
    renderTemplate("configs/generate-only.config.ts.txt", {
      __SCHEMA_PATH__: "prisma",
    }),
  );

  const genRes = runBin(
    PRISMA_BIN,
    ["generate", "--no-hints", "--config", "prisma.config.ts"],
    workDir,
  );
  expect(genRes.status, genRes.stderr).toBe(0);

  const dmmf = JSON.parse(
    readFileSync(path.join(workDir, "dmmf.json"), "utf8"),
  ) as DmmfDatamodel;
  return { clientDir: path.join(workDir, "gen"), dmmf };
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

interface PositiveCaseSpec {
  id: string;
  line: number;
  statement: string;
}

function buildPositiveProbeSource(
  clientImportPath: string,
  enumsImportPath: string,
  phase: Phase,
  candidate: Candidate,
  side: Side,
  ownModels: string[],
): { source: string; cases: PositiveCaseSpec[] } {
  const lines: string[] = [
    `import type { Prisma, PrismaClient } from "${clientImportPath}";`,
    `import { ${side === "shared" ? "SharedRole" : "NetworkJobKind"} } from "${enumsImportPath}";`,
    "",
    "type TxClient = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];",
    "",
    "export async function positiveOwnSideProbes(db: PrismaClient): Promise<void> {",
  ];
  const cases: PositiveCaseSpec[] = [];

  const addPositiveCase = (id: string, statement: string) => {
    const lineNumber = lines.length + 1;
    lines.push(statement);
    cases.push({ id, line: lineNumber, statement });
  };

  // Metadata-derived positive delegate check for every own model on root client
  for (const model of ownModels) {
    const delegate = lowerFirst(model);
    addPositiveCase(
      `pos:${side}:root-delegate:${model}`,
      `  void db.${delegate}.findMany();`,
    );
  }

  // Metadata-derived positive delegate check for every own model on transaction client
  lines.push("  await db.$transaction(async (tx: TxClient) => {");
  for (const model of ownModels) {
    const delegate = lowerFirst(model);
    addPositiveCase(
      `pos:${side}:tx-delegate:${model}`,
      `    void tx.${delegate}.findMany();`,
    );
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
  return { source: lines.join("\n"), cases };
}

interface NegativeCaseSpec {
  id: string;
  line: number;
  statement: string;
  expectedCodes: string[];
}

function buildMixedKeyPlainControlSource(
  clientImportPath: string,
  side: Side,
): string {
  const header = [
    `import type { PrismaClient } from "${clientImportPath}";`,
    "type TxClient = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];",
    "declare const db: PrismaClient;",
    "declare const tx: TxClient;",
  ];
  if (side === "network") {
    return [
      ...header,
      `export const plain_root_create = db.job.create({ data: { workspaceId: "01950000-0000-7000-8000-000000000001", workspace: { connect: { id: "x" } } } });`,
      `export const plain_root_select = db.job.findMany({ select: { id: true, workspace: true } });`,
      `export const plain_root_include = db.job.findMany({ include: { transaction: true, workspace: true } });`,
      `export const plain_root_where = db.job.findMany({ where: { id: "x", workspace: {} } });`,
      `export const plain_root_orderBy = db.job.findMany({ orderBy: { id: "asc", workspace: { id: "asc" } } });`,
      `export const plain_tx_create = tx.job.create({ data: { workspaceId: "01950000-0000-7000-8000-000000000001", workspace: { connect: { id: "x" } } } });`,
      `export const plain_tx_select = tx.job.findMany({ select: { id: true, workspace: true } });`,
      `export const plain_tx_include = tx.job.findMany({ include: { transaction: true, workspace: true } });`,
      `export const plain_tx_where = tx.job.findMany({ where: { id: "x", workspace: {} } });`,
      `export const plain_tx_orderBy = tx.job.findMany({ orderBy: { id: "asc", workspace: { id: "asc" } } });`,
      "",
    ].join("\n");
  }
  return [
    ...header,
    `export const plain_root_create = db.workspace.create({ data: { name: "w", jobs: { connect: { id: "x" } } } });`,
    `export const plain_root_select = db.workspace.findMany({ select: { id: true, jobs: true } });`,
    `export const plain_root_include = db.workspace.findMany({ include: { tasks: true, jobs: true } });`,
    `export const plain_root_where = db.workspace.findMany({ where: { id: "x", jobs: {} } });`,
    `export const plain_root_orderBy = db.workspace.findMany({ orderBy: { id: "asc", jobs: { _count: "asc" } } });`,
    `export const plain_tx_create = tx.workspace.create({ data: { name: "w", jobs: { connect: { id: "x" } } } });`,
    `export const plain_tx_select = tx.workspace.findMany({ select: { id: true, jobs: true } });`,
    `export const plain_tx_include = tx.workspace.findMany({ include: { tasks: true, jobs: true } });`,
    `export const plain_tx_where = tx.workspace.findMany({ where: { id: "x", jobs: {} } });`,
    `export const plain_tx_orderBy = tx.workspace.findMany({ orderBy: { id: "asc", jobs: { _count: "asc" } } });`,
    "",
  ].join("\n");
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
    cases.push({ id, line: lineNumber, statement, expectedCodes });
  };

  // 1. Metadata-derived opposite delegates (root & tx) and opposite payload/model types
  for (const model of oppositeModels) {
    const delegate = lowerFirst(model);
    addCase(
      `neg:${side}:root-delegate:${model}`,
      `export const neg_root_${model} = db.${delegate}.findMany();`,
      ["TS2339", "TS2551"],
    );
    addCase(
      `neg:${side}:tx-delegate:${model}`,
      `export const neg_tx_${model} = tx.${delegate}.findMany();`,
      ["TS2339", "TS2551"],
    );
    addCase(
      `neg:${side}:payload:${model}`,
      `export type NegPayload_${model} = Prisma.$${model}Payload;`,
      ["TS2694", "TS2724"],
    );
    addCase(
      `neg:${side}:model-type:${model}`,
      `export type NegModel_${model} = Models.${model}Model;`,
      ["TS2694", "TS2724"],
    );
  }

  // 2. Metadata-derived standalone crossing relation field rejection
  //    (include, select, where, orderBy, _count, tx include, nested connect/create)
  for (const entry of ownCrossingFields) {
    const delegate = lowerFirst(entry.ownerModel);
    const key = `${entry.ownerModel}_${entry.fieldName}`;
    addCase(
      `neg:${side}:crossing-include:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_inc_${key} = db.${delegate}.findMany({ include: { ${entry.fieldName}: true } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `neg:${side}:crossing-select:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_sel_${key} = db.${delegate}.findMany({ select: { ${entry.fieldName}: true } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `neg:${side}:crossing-where:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_whr_${key} = db.${delegate}.findMany({ where: { ${entry.fieldName}: {} } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `neg:${side}:crossing-orderBy:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_ord_${key} = db.${delegate}.findMany({ orderBy: { ${entry.fieldName}: { _count: "asc" } } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `neg:${side}:crossing-count:${entry.ownerModel}.${entry.fieldName}`,
      `export const neg_cnt_${key} = db.${delegate}.findMany({ select: { _count: { select: { ${entry.fieldName}: true } } } });`,
      ["TS2353", "TS2561", "TS2322", "TS2769"],
    );
    addCase(
      `neg:${side}:crossing-tx-include:${entry.ownerModel}.${entry.fieldName}`,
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
          `neg:${side}:crossing-nested-connect:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_con_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { connect: { id: "x" } } } });`,
          ["TS2353", "TS2561", "TS2322", "TS2769", "TS2345"],
        );
        addCase(
          `neg:${side}:crossing-nested-create:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_crt_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { create: {} } } });`,
          ["TS2353", "TS2561", "TS2322", "TS2769", "TS2345"],
        );
      } else {
        addCase(
          `neg:${side}:crossing-nested-connect:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_con_sat_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { connect: { id: "x" } } } } satisfies Prisma.JobCreateArgs);`,
          ["TS2353", "TS2561", "TS2322", "TS2769"],
        );
        addCase(
          `neg:${side}:crossing-nested-create:${entry.ownerModel}.${entry.fieldName}`,
          `export const neg_crt_sat_${key} = db.${delegate}.create({ data: { ${entry.fieldName}: { create: {} } } } satisfies Prisma.JobCreateArgs);`,
          ["TS2353", "TS2561", "TS2322", "TS2769"],
        );
      }
    }
  }

  // 3. Mixed valid-key + removed-crossing-key calls WITH explicit `satisfies`
  //    (root & tx clients): rejected by TypeScript even when a valid key sits
  //    beside the removed crossing relation key.
  for (const [clientKind, clientVar] of [
    ["root", "db"],
    ["tx", "tx"],
  ] as const) {
    if (side === "network") {
      addCase(
        `neg:network:mixed-satisfies-${clientKind}:create`,
        `export const neg_mix_${clientKind}_create = ${clientVar}.job.create({ data: { workspaceId: "01950000-0000-7000-8000-000000000001", workspace: { connect: { id: "x" } } } } satisfies Prisma.JobCreateArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:network:mixed-satisfies-${clientKind}:select`,
        `export const neg_mix_${clientKind}_select = ${clientVar}.job.findMany({ select: { id: true, workspace: true } } satisfies Prisma.JobFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:network:mixed-satisfies-${clientKind}:include`,
        `export const neg_mix_${clientKind}_include = ${clientVar}.job.findMany({ include: { transaction: true, workspace: true } } satisfies Prisma.JobFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:network:mixed-satisfies-${clientKind}:where`,
        `export const neg_mix_${clientKind}_where = ${clientVar}.job.findMany({ where: { id: "x", workspace: {} } } satisfies Prisma.JobFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:network:mixed-satisfies-${clientKind}:orderBy`,
        `export const neg_mix_${clientKind}_orderBy = ${clientVar}.job.findMany({ orderBy: { id: "asc", workspace: { id: "asc" } } } satisfies Prisma.JobFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
    } else {
      addCase(
        `neg:shared:mixed-satisfies-${clientKind}:create`,
        `export const neg_mix_${clientKind}_create = ${clientVar}.workspace.create({ data: { name: "w", jobs: { connect: { id: "x" } } } } satisfies Prisma.WorkspaceCreateArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:shared:mixed-satisfies-${clientKind}:select`,
        `export const neg_mix_${clientKind}_select = ${clientVar}.workspace.findMany({ select: { id: true, jobs: true } } satisfies Prisma.WorkspaceFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:shared:mixed-satisfies-${clientKind}:include`,
        `export const neg_mix_${clientKind}_include = ${clientVar}.workspace.findMany({ include: { tasks: true, jobs: true } } satisfies Prisma.WorkspaceFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:shared:mixed-satisfies-${clientKind}:where`,
        `export const neg_mix_${clientKind}_where = ${clientVar}.workspace.findMany({ where: { id: "x", jobs: {} } } satisfies Prisma.WorkspaceFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
      addCase(
        `neg:shared:mixed-satisfies-${clientKind}:orderBy`,
        `export const neg_mix_${clientKind}_orderBy = ${clientVar}.workspace.findMany({ orderBy: { id: "asc", jobs: { _count: "asc" } } } satisfies Prisma.WorkspaceFindManyArgs);`,
        ["TS2353", "TS2561"],
      );
    }
  }

  // 4. Special cases: opposite enum type in Candidate 2, and CreateInput boundary
  if (candidate === "c2") {
    const oppositeEnum = side === "shared" ? "NetworkJobKind" : "SharedRole";
    addCase(
      `neg:${side}:special:opposite-enum:${oppositeEnum}`,
      `export type NegEnum_${oppositeEnum} = Enums.${oppositeEnum};`,
      ["TS2694"],
    );
    if (side === "network") {
      addCase(
        "neg:network:special:c2-missing-required-workspaceId",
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
        "neg:network:special:c1-ignored-required-relation-mixed-create",
        `export const neg_c1_mix = db.job.create({ data: { workspaceId: "01950000-0000-7000-8000-000000000001", transaction: { connect: { id: "tx-1" } } } });`,
        ["TS2322", "TS2353", "TS2769"],
      );
    }
  }

  lines.push("");
  return { source: lines.join("\n"), cases };
}

interface EmittedSideProbes {
  positiveSource: string;
  positiveCases: PositiveCaseSpec[];
  negativeSource: string;
  negativeCases: NegativeCaseSpec[];
}

function assertCompilerProbeCompleteness(params: {
  allModels: string[];
  sideByModel: Record<string, Side>;
  crossingFields: CrossingRelationEntry[];
  viewModels: Set<string>;
  emittedBySide: Record<Side, EmittedSideProbes>;
}): void {
  const { allModels, sideByModel, crossingFields, viewModels, emittedBySide } =
    params;

  // Verify every recorded case ID actually matches the exact emitted line
  // submitted to `tsc`, preventing bookkeeping from drifting from probe text.
  const emittedPositiveIds: string[] = [];
  const emittedNegativeIds: string[] = [];
  for (const side of ["shared", "network"] as const) {
    const emitted = emittedBySide[side];
    const posLines = emitted.positiveSource.split("\n");
    for (const spec of emitted.positiveCases) {
      if (posLines[spec.line - 1] !== spec.statement) {
        throw new Error(
          `positive probe ${spec.id} at line ${spec.line} does not match emitted source`,
        );
      }
      emittedPositiveIds.push(spec.id);
    }
    const negLines = emitted.negativeSource.split("\n");
    for (const spec of emitted.negativeCases) {
      if (negLines[spec.line - 1] !== spec.statement) {
        throw new Error(
          `negative probe ${spec.id} at line ${spec.line} does not match emitted source`,
        );
      }
      if (!spec.id.includes(":special:")) {
        emittedNegativeIds.push(spec.id);
      }
    }
  }

  // Derive the exact required positive & negative case sets from canonical metadata.
  const requiredPositiveIds: string[] = [];
  const requiredNegativeIds: string[] = [];

  for (const side of ["shared", "network"] as const) {
    const ownModels = allModels.filter((m) => sideByModel[m] === side);
    const oppositeModels = allModels.filter((m) => sideByModel[m] !== side);
    const ownCrossing = crossingFields.filter((c) => c.ownerSide === side);

    for (const model of ownModels) {
      requiredPositiveIds.push(
        `pos:${side}:root-delegate:${model}`,
        `pos:${side}:tx-delegate:${model}`,
      );
    }
    for (const model of oppositeModels) {
      requiredNegativeIds.push(
        `neg:${side}:root-delegate:${model}`,
        `neg:${side}:tx-delegate:${model}`,
        `neg:${side}:payload:${model}`,
        `neg:${side}:model-type:${model}`,
      );
    }
    for (const entry of ownCrossing) {
      requiredNegativeIds.push(
        `neg:${side}:crossing-include:${entry.ownerModel}.${entry.fieldName}`,
        `neg:${side}:crossing-select:${entry.ownerModel}.${entry.fieldName}`,
        `neg:${side}:crossing-where:${entry.ownerModel}.${entry.fieldName}`,
        `neg:${side}:crossing-orderBy:${entry.ownerModel}.${entry.fieldName}`,
        `neg:${side}:crossing-count:${entry.ownerModel}.${entry.fieldName}`,
        `neg:${side}:crossing-tx-include:${entry.ownerModel}.${entry.fieldName}`,
      );
      if (!viewModels.has(entry.ownerModel)) {
        requiredNegativeIds.push(
          `neg:${side}:crossing-nested-connect:${entry.ownerModel}.${entry.fieldName}`,
          `neg:${side}:crossing-nested-create:${entry.ownerModel}.${entry.fieldName}`,
        );
      }
    }
    for (const clientKind of ["root", "tx"] as const) {
      for (const op of [
        "create",
        "select",
        "include",
        "where",
        "orderBy",
      ] as const) {
        requiredNegativeIds.push(
          `neg:${side}:mixed-satisfies-${clientKind}:${op}`,
        );
      }
    }
  }

  const checkExactSet = (
    label: string,
    actual: string[],
    expected: string[],
  ) => {
    const actualSet = new Set(actual);
    const expectedSet = new Set(expected);
    const missing = [...expectedSet].filter((id) => !actualSet.has(id)).sort();
    const unexpected = [...actualSet]
      .filter((id) => !expectedSet.has(id))
      .sort();
    if (missing.length > 0 || unexpected.length > 0) {
      throw new Error(
        `${label} completeness mismatch: missing=${JSON.stringify(missing)}, unexpected=${JSON.stringify(unexpected)}`,
      );
    }
  };

  checkExactSet("positive probes", emittedPositiveIds, requiredPositiveIds);
  checkExactSet("negative probes", emittedNegativeIds, requiredNegativeIds);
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
    it("pins Prisma CLI, client, and adapter to 7.10.1 and matches the tracked schema-file manifest", () => {
      expect(packageJson.devDependencies.prisma).toBe("7.10.1");
      expect(packageJson.dependencies["@prisma/client"]).toBe("7.10.1");
      expect(packageJson.dependencies["@prisma/adapter-pg"]).toBe("7.10.1");

      const schemaFiles = readdirSync(REAL_PRISMA_DIR)
        .filter((name) => name.endsWith(".prisma"))
        .sort((a, b) => a.localeCompare(b));
      expect(schemaFiles.length).toBeGreaterThan(0);
      expect(schemaFiles).toContain("schema.prisma");

      const gitLs = runBin(
        "git",
        ["ls-files", "--", "packages/database/prisma/*.prisma"],
        REPO_ROOT,
      );
      expect(gitLs.status, gitLs.stderr).toBe(0);
      const trackedFiles = gitLs.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => path.basename(line))
        .sort((a, b) => a.localeCompare(b));
      expect(schemaFiles).toEqual(trackedFiles);

      for (const file of schemaFiles) {
        expect(
          readFileSync(path.join(REAL_PRISMA_DIR, file), "utf8").length,
        ).toBeGreaterThan(0);
      }
    });

    it("derives and guards the complete real crossing relation and FK inventory from freshly generated metadata", async () => {
      const realWorkDir = path.join(scratchRoot, "real-baseline");
      const { clientDir, dmmf } = generateFreshClientAndDmmf(
        realWorkDir,
        REAL_PRISMA_DIR,
        "schema.prisma",
      );
      const freshMeta = await readGeneratedMetadata(clientDir);
      const dataModel = freshMeta.models;

      const networkSet = new Set(Object.keys(networkTables.network));
      const sharedSet = new Set(Object.keys(networkTables.shared));
      const expectedUnion = [...networkSet, ...sharedSet].sort((a, b) =>
        a.localeCompare(b),
      );
      const sideOf = (model: string): Side =>
        networkSet.has(model) ? "network" : "shared";

      expect(Object.keys(dataModel).sort((a, b) => a.localeCompare(b))).toEqual(
        expectedUnion,
      );
      expect(freshMeta.modelNames).toEqual(expectedUnion);
      expect(
        dmmf.models.map((m) => m.name).sort((a, b) => a.localeCompare(b)),
      ).toEqual(expectedUnion);

      const inventory = deriveAndValidateCrossingInventory(
        dmmf,
        dataModel,
        sideOf,
      );
      expect(inventory.crossingRelations.length).toBeGreaterThan(0);

      const networkToShared = inventory.crossingRelations.filter(
        (c) => c.ownerSide === "network",
      );
      const sharedToNetwork = inventory.crossingRelations.filter(
        (c) => c.ownerSide === "shared",
      );
      expect(networkToShared.length).toBe(sharedToNetwork.length);
      expect(
        networkToShared
          .map((c) => c.relationName)
          .sort((a, b) => String(a).localeCompare(String(b))),
      ).toEqual(
        sharedToNetwork
          .map((c) => c.relationName)
          .sort((a, b) => String(a).localeCompare(String(b))),
      );

      // Guard the complete real crossing FK table (identities, column orders,
      // nullabilities, onDelete, onUpdate, and ticket-54 retirements).
      // @ignore hides this physical FK from Prisma. 54-7 removes its entry with the column.
      const physicalOnlyForeignKeys = new Set(["taskEvent_transactionId_fkey"]);
      const exposedForeignKeys = expectedRealCrossingFks.filter(
        (fk) => !physicalOnlyForeignKeys.has(fk.constraintName),
      );
      expect(exposedForeignKeys).toHaveLength(
        expectedRealCrossingFks.length - physicalOnlyForeignKeys.size,
      );
      expect(inventory.crossingForeignKeys).toEqual(exposedForeignKeys);
      const retiredFks = inventory.crossingForeignKeys.filter(
        (fk) => fk.status !== "kept",
      );
      expect(
        retiredFks.map((fk) => `${fk.ownerModel}.${fk.fieldName}:${fk.status}`),
      ).toEqual(["SokoBotDelegation.job:retires in 54-13"]);
      expect(inventory.keptForeignKeys.length).toBe(
        inventory.crossingForeignKeys.length - retiredFks.length,
      );

      // Verify every crossing FK in the current canonical fixture carries the
      // exact real column order, nullability, onDelete, and onUpdate actions.
      const fixtureWorkDir = path.join(scratchRoot, "fixture-fk-parity");
      const fixtureSchemaSrc = path.join(fixtureWorkDir, "src");
      mkdirSync(fixtureSchemaSrc, { recursive: true });
      writeFileSync(
        path.join(fixtureSchemaSrc, "header.prisma"),
        renderTemplate("headers/combined-header.prisma", {
          __OUTPUT__: "../gen",
        }),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-shared.prisma"),
        path.join(fixtureSchemaSrc, "shared.prisma"),
      );
      cpSync(
        path.join(FIXTURES_ROOT, "current/canonical-network.prisma"),
        path.join(fixtureSchemaSrc, "network.prisma"),
      );
      const { dmmf: fixtureDmmf } = generateFreshClientAndDmmf(
        path.join(fixtureWorkDir, "run"),
        fixtureSchemaSrc,
        "header.prisma",
      );
      const fixtureCrossingFks = extractCrossingForeignKeysFromDmmf(
        fixtureDmmf.models,
        (model) => FIXTURE_SIDE_BY_MODEL[model],
      );
      const realByConstraint = new Map(
        expectedRealCrossingFks.map((fk) => [fk.constraintName, fk]),
      );
      expect(fixtureCrossingFks.length).toBeGreaterThan(0);
      for (const fixtureFk of fixtureCrossingFks) {
        const realFk = realByConstraint.get(fixtureFk.constraintName);
        expect(
          realFk,
          `fixture crossing FK ${fixtureFk.constraintName} has no counterpart in real schema`,
        ).toBeDefined();
        expect(fixtureFk).toEqual(realFk);
      }

      // Guard mutation 1: deleting paired crossing relations (Job.owner +
      // User.ownedJobs) from runtime metadata fails inventory derivation.
      const mutatedRuntimeModels: Record<string, RuntimeModel> = {
        ...dataModel,
        Job: {
          ...dataModel.Job,
          fields: dataModel.Job.fields.filter((f) => f.name !== "owner"),
        },
        User: {
          ...dataModel.User,
          fields: dataModel.User.fields.filter((f) => f.name !== "ownedJobs"),
        },
      };
      expect(() =>
        deriveAndValidateCrossingInventory(dmmf, mutatedRuntimeModels, sideOf),
      ).toThrow(/crossing relation mismatch/);

      // Guard mutation 2: changing SokoBotUsage.user onDelete to SetNull in
      // DMMF diverges from the committed real crossing FK inventory.
      const mutatedDmmf: DmmfDatamodel = {
        ...dmmf,
        models: dmmf.models.map((m) =>
          m.name !== "SokoBotUsage"
            ? m
            : {
                ...m,
                fields: m.fields.map((f) =>
                  f.name !== "user" ? f : { ...f, relationOnDelete: "SetNull" },
                ),
              },
        ),
      };
      const mutatedInventory = deriveAndValidateCrossingInventory(
        mutatedDmmf,
        dataModel,
        sideOf,
      );
      expect(mutatedInventory.crossingForeignKeys).not.toEqual(
        exposedForeignKeys,
      );

      // Enum users derived strictly from freshly generated runtime metadata.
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
    }, 60_000);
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
        "proves API/type isolation, mixed-key plain-call limits, enum boundary, and emitted-probe completeness for %s",
        async (candidate) => {
          const allModels = Object.keys(phaseCanonicalModels).sort((a, b) =>
            a.localeCompare(b),
          );
          const emittedBySide = {} as Record<Side, EmittedSideProbes>;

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
            const positiveProbe = buildPositiveProbeSource(
              "../gen/client.ts",
              "../gen/enums.ts",
              phase,
              candidate,
              side,
              ownModels,
            );
            const posCheck = runTscCheck(scratchRoot, positiveDir, {
              "positive.ts": positiveProbe.source,
            });
            expect(posCheck.status, posCheck.raw).toBe(0);
            expect(posCheck.diagnostics, posCheck.raw).toEqual([]);

            // Negative compile probe: every negative case must fail with its
            // intended member/type error and never an unresolved import/name.
            const negativeDir = path.join(workDir, "tsc-negative");
            const negativeProbe = buildNegativeProbeSource(
              "../gen/client.ts",
              "../gen/models.ts",
              "../gen/enums.ts",
              candidate,
              side,
              oppositeModels,
              ownCrossing,
            );
            const negCheck = runTscCheck(scratchRoot, negativeDir, {
              "negative.ts": negativeProbe.source,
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

            const expectedLines = new Set(
              negativeProbe.cases.map((c) => c.line),
            );
            for (const spec of negativeProbe.cases) {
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

            // Fixed negative control for BOTH candidates, sides, and root/tx
            // clients: Prisma's generic argument inference skips excess-property
            // checks whenever a valid key sits beside a removed crossing key, so
            // plain calls compile with 0 diagnostics (whereas the same calls with
            // `satisfies Prisma.<Model>...Args` failed above).
            const mixedPlainDir = path.join(workDir, "tsc-mixed-plain-control");
            const mixedPlainCheck = runTscCheck(scratchRoot, mixedPlainDir, {
              "mixed-plain.ts": buildMixedKeyPlainControlSource(
                "../gen/client.ts",
                side,
              ),
            });
            expect(mixedPlainCheck.status, mixedPlainCheck.raw).toBe(0);
            expect(mixedPlainCheck.diagnostics, mixedPlainCheck.raw).toEqual(
              [],
            );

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

            emittedBySide[side] = {
              positiveSource: positiveProbe.source,
              positiveCases: positiveProbe.cases,
              negativeSource: negativeProbe.source,
              negativeCases: negativeProbe.cases,
            };
          }

          // Completeness guard derived from emitted probe cases actually
          // submitted to `tsc`, compared against canonical metadata.
          assertCompilerProbeCompleteness({
            allModels,
            sideByModel: FIXTURE_SIDE_BY_MODEL,
            crossingFields: phaseCrossing,
            viewModels: FIXTURE_VIEW_MODELS,
            emittedBySide,
          });
        },
        45_000,
      );

      it("fails compiler completeness when a model or crossing field is omitted or placed in the wrong subset", () => {
        const allModels = Object.keys(phaseCanonicalModels).sort((a, b) =>
          a.localeCompare(b),
        );
        const buildComplete = (): Record<Side, EmittedSideProbes> => {
          const out = {} as Record<Side, EmittedSideProbes>;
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
            const pos = buildPositiveProbeSource(
              "../gen/client.ts",
              "../gen/enums.ts",
              phase,
              "c2",
              side,
              ownModels,
            );
            const neg = buildNegativeProbeSource(
              "../gen/client.ts",
              "../gen/models.ts",
              "../gen/enums.ts",
              "c2",
              side,
              oppositeModels,
              ownCrossing,
            );
            out[side] = {
              positiveSource: pos.source,
              positiveCases: pos.cases,
              negativeSource: neg.source,
              negativeCases: neg.cases,
            };
          }
          return out;
        };

        // Baseline passes.
        assertCompilerProbeCompleteness({
          allModels,
          sideByModel: FIXTURE_SIDE_BY_MODEL,
          crossingFields: phaseCrossing,
          viewModels: FIXTURE_VIEW_MODELS,
          emittedBySide: buildComplete(),
        });

        // Mutation A: omit Job from network positive delegates and from shared
        // opposite delegate/payload/model-type probes.
        const omittedJob = buildComplete();
        const netWithoutJob = buildPositiveProbeSource(
          "../gen/client.ts",
          "../gen/enums.ts",
          phase,
          "c2",
          "network",
          allModels.filter(
            (m) => FIXTURE_SIDE_BY_MODEL[m] === "network" && m !== "Job",
          ),
        );
        const sharedWithoutOppJob = buildNegativeProbeSource(
          "../gen/client.ts",
          "../gen/models.ts",
          "../gen/enums.ts",
          "c2",
          "shared",
          allModels.filter(
            (m) => FIXTURE_SIDE_BY_MODEL[m] !== "shared" && m !== "Job",
          ),
          phaseCrossing.filter((c) => c.ownerSide === "shared"),
        );
        omittedJob.network.positiveSource = netWithoutJob.source;
        omittedJob.network.positiveCases = netWithoutJob.cases;
        omittedJob.shared.negativeSource = sharedWithoutOppJob.source;
        omittedJob.shared.negativeCases = sharedWithoutOppJob.cases;
        expect(() =>
          assertCompilerProbeCompleteness({
            allModels,
            sideByModel: FIXTURE_SIDE_BY_MODEL,
            crossingFields: phaseCrossing,
            viewModels: FIXTURE_VIEW_MODELS,
            emittedBySide: omittedJob,
          }),
        ).toThrow(/pos:network:root-delegate:Job/);

        // Mutation B: omit every Job.workspace crossing probe from network negative probes.
        const omittedJobWorkspace = buildComplete();
        const netWithoutJobWorkspace = buildNegativeProbeSource(
          "../gen/client.ts",
          "../gen/models.ts",
          "../gen/enums.ts",
          "c2",
          "network",
          allModels.filter((m) => FIXTURE_SIDE_BY_MODEL[m] !== "network"),
          phaseCrossing.filter(
            (c) =>
              c.ownerSide === "network" &&
              !(c.ownerModel === "Job" && c.fieldName === "workspace"),
          ),
        );
        omittedJobWorkspace.network.negativeSource =
          netWithoutJobWorkspace.source;
        omittedJobWorkspace.network.negativeCases =
          netWithoutJobWorkspace.cases;
        expect(() =>
          assertCompilerProbeCompleteness({
            allModels,
            sideByModel: FIXTURE_SIDE_BY_MODEL,
            crossingFields: phaseCrossing,
            viewModels: FIXTURE_VIEW_MODELS,
            emittedBySide: omittedJobWorkspace,
          }),
        ).toThrow(/neg:network:crossing-include:Job\.workspace/);

        // Mutation C: place a model (Job) in the wrong subset (shared).
        const wrongSideModel = buildComplete();
        const sharedWithJob = buildPositiveProbeSource(
          "../gen/client.ts",
          "../gen/enums.ts",
          phase,
          "c2",
          "shared",
          [
            ...allModels.filter((m) => FIXTURE_SIDE_BY_MODEL[m] === "shared"),
            "Job",
          ],
        );
        wrongSideModel.shared.positiveSource = sharedWithJob.source;
        wrongSideModel.shared.positiveCases = sharedWithJob.cases;
        expect(() =>
          assertCompilerProbeCompleteness({
            allModels,
            sideByModel: FIXTURE_SIDE_BY_MODEL,
            crossingFields: phaseCrossing,
            viewModels: FIXTURE_VIEW_MODELS,
            emittedBySide: wrongSideModel,
          }),
        ).toThrow(/unexpected=.*pos:shared:root-delegate:Job/);

        // Mutation D: place a crossing field (Job.workspace) in the wrong subset (shared).
        const wrongSideField = buildComplete();
        const jobWorkspaceEntry = phaseCrossing.find(
          (c) => c.ownerModel === "Job" && c.fieldName === "workspace",
        );
        expect(jobWorkspaceEntry).toBeDefined();
        const sharedWithJobWorkspace = buildNegativeProbeSource(
          "../gen/client.ts",
          "../gen/models.ts",
          "../gen/enums.ts",
          "c2",
          "shared",
          allModels.filter((m) => FIXTURE_SIDE_BY_MODEL[m] !== "shared"),
          [
            ...phaseCrossing.filter((c) => c.ownerSide === "shared"),
            jobWorkspaceEntry as CrossingRelationEntry,
          ],
        );
        wrongSideField.shared.negativeSource = sharedWithJobWorkspace.source;
        wrongSideField.shared.negativeCases = sharedWithJobWorkspace.cases;
        expect(() =>
          assertCompilerProbeCompleteness({
            allModels,
            sideByModel: FIXTURE_SIDE_BY_MODEL,
            crossingFields: phaseCrossing,
            viewModels: FIXTURE_VIEW_MODELS,
            emittedBySide: wrongSideField,
          }),
        ).toThrow(/unexpected=.*neg:shared:crossing-include:Job\.workspace/);
      });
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
