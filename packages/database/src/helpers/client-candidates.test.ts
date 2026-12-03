import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import placement from "../../prisma/network-tables.json" with { type: "json" };
import {
  assertNoCandidateImports,
  inventoryCandidateImports,
} from "../../scripts/client-candidate-inventory.js";
import {
  diffFileMaps,
  hashDirectory,
  runTscCheck,
} from "../../scripts/client-candidate-test-helpers.js";
import {
  captureDatamodel,
  type Datamodel,
  deriveClientSchemas,
  loadSchemaSources,
  publishClientSchemas,
  scanSchema,
} from "../../scripts/derive-client-schemas.js";
import {
  generateClientCandidates,
  renderCandidateInput,
} from "../../scripts/generate-client-candidates.js";
import type { PrismaClient as NetworkCandidate } from "../generated/prisma-network/client.js";
import type { PrismaClient as SharedCandidate } from "../generated/prisma-shared/client.js";

interface CandidateClients {
  shared: SharedCandidate;
  network: NetworkCandidate;
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
// CI on 2026-12-01 hit 120 s for deterministic generation and 65 s for prepared-input checks.
const CLIENT_CANDIDATE_TIMEOUT_MS = 360_000;
const INTERRUPTION_MARKER_TIMEOUT_MS = 120_000;
const SIDES = ["shared", "network"] as const;
const PRISMA = path.join(ROOT, "node_modules/prisma/build/index.js");
const TSX = path.join(ROOT, "node_modules/tsx/dist/loader.mjs");
const SOURCES = loadSchemaSources(path.join(ROOT, "prisma"));
const DECLARATIONS = SOURCES.flatMap((source) =>
  scanSchema(source).map((decl) => ({ source, decl })),
);
const VIEWS = new Set(
  DECLARATIONS.filter(({ decl }) => decl.kind === "view").map(
    ({ decl }) => decl.name,
  ),
);
let scratch: string;
let checkout: ReturnType<typeof checkoutGeneration>;
// Private package copy holding the baseline generation; tests never write the checkout.
let base: string;
let metadata: Datamodel;
let clean: Record<(typeof SIDES)[number], ReturnType<typeof hashDirectory>>;

function candidate(root: string, side: keyof CandidateClients) {
  return path.join(root, `src/generated/prisma-${side}`);
}
// Identity of every checkout generated file, so a rewrite with equal bytes still shows.
function checkoutGeneration() {
  const dir = path.join(ROOT, "src/generated");
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        const { ino, mtimeMs } = statSync(file);
        return [path.relative(dir, file), `${ino}:${mtimeMs}`];
      }),
  );
}
function makeCopy() {
  const root = mkdtempSync(path.join(scratch, "package-"));
  symlinkSync(
    path.join(ROOT, "node_modules"),
    path.join(root, "node_modules"),
    "dir",
  );
  for (const file of [
    "package.json",
    "tsconfig.json",
    "prisma.shared.config.ts",
    "prisma.network.config.ts",
    "scripts/generation-only.ts",
    "scripts/derive-client-schemas.ts",
    "scripts/generate-client-candidates.ts",
    "prisma/network-tables.json",
    "schemas/client-subsets/shared.prisma",
    "schemas/client-subsets/network.prisma",
    ...SOURCES.map((source) => `prisma/${source.path}`),
  ]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    copyFileSync(path.join(ROOT, file), path.join(root, file));
  }
  return root;
}
function cli(
  root: string,
  side: string,
  command: string[],
  cwd = root,
  preload?: string,
) {
  return spawnSync(
    process.execPath,
    [
      ...(preload ? ["--import", preload] : []),
      PRISMA,
      ...command,
      "--config",
      path.join(root, `prisma.${side}.config.ts`),
    ],
    { cwd, encoding: "utf8", timeout: CLIENT_CANDIDATE_TIMEOUT_MS },
  );
}
function run(root: string, preload?: string) {
  return spawnSync(
    process.execPath,
    [
      ...(preload ? ["--import", preload] : []),
      "--import",
      TSX,
      path.join(root, "scripts/generate-client-candidates.ts"),
    ],
    { cwd: root, encoding: "utf8", timeout: CLIENT_CANDIDATE_TIMEOUT_MS },
  );
}
function assertSet(actual: string[], expected: string[]) {
  expect(actual.length).toBe(new Set(actual).size);
  expect([...actual].sort()).toEqual([...expected].sort());
}

beforeAll(() => {
  checkout = checkoutGeneration();
  scratch = mkdtempSync(path.join(tmpdir(), "sokosumi-candidates-"));
  metadata = captureDatamodel(SOURCES);
  base = makeCopy();
  generateClientCandidates(base);
  clean = {
    shared: hashDirectory(candidate(base, "shared")),
    network: hashDirectory(candidate(base, "network")),
  };
}, CLIENT_CANDIDATE_TIMEOUT_MS);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("restricted client candidates", {
  timeout: CLIENT_CANDIDATE_TIMEOUT_MS,
}, () => {
  it("retains canonical headers and exact projected declarations", () => {
    expect(() => renderCandidateInput([], "", "../../prisma-shared")).toThrow(
      "canonical",
    );
    for (const side of SIDES) {
      const input = readFileSync(
        path.join(base, `src/generated/client-inputs/${side}/schema.prisma`),
        "utf8",
      );
      const subset = readFileSync(
        path.join(ROOT, `schemas/client-subsets/${side}.prisma`),
        "utf8",
      );
      expect(input).toBe(
        renderCandidateInput(SOURCES, subset, `../../prisma-${side}`),
      );
      const actual = captureDatamodel([
        { path: "schema.prisma", content: input },
      ]);
      const models = metadata.models.filter(
        (model) => model.name in placement[side],
      );
      const expected = models.map((model) => ({
        ...model,
        fields: model.fields
          .filter(
            (field) => field.kind !== "object" || field.type in placement[side],
          )
          .map((field) => ({
            ...field,
            isReadOnly:
              field.isReadOnly &&
              model.fields.some(
                (relation) =>
                  relation.kind === "object" &&
                  relation.type in placement[side] &&
                  (relation.relationFromFields ?? []).includes(field.name),
              ),
          })),
      }));
      expect(actual).toEqual({
        ...metadata,
        models: expected,
        enums: metadata.enums.filter(
          (value) =>
            placement.networkEnums.includes(value.name) ===
            (side === "network"),
        ),
        indexes: metadata.indexes.filter(
          (index) => index.model in placement[side],
        ),
      });
      assertSet(
        readdirSync(path.join(candidate(base, side), "models")).map((name) =>
          name.replace(/\.ts$/, ""),
        ),
        models.map((model) => model.name),
      );
      const enums = readFileSync(
        path.join(candidate(base, side), "enums.ts"),
        "utf8",
      );
      assertSet(
        [...enums.matchAll(/^export const (\w+) =/gm)].map((match) => match[1]),
        actual.enums.map((value) => value.name),
      );
      const parsed = scanSchema({ path: "prepared", content: input });
      for (const { decl } of DECLARATIONS.filter(
        ({ decl }) => decl.name in placement[side],
      )) {
        const emitted = parsed.find((value) => value.name === decl.name)!;
        for (const member of decl.members.filter(
          (value) => value.unsupported || !value.name,
        ))
          expect(
            emitted.members.some((value) => value.text === member.text),
            `${decl.name}.${member.name}`,
          ).toBe(true);
      }
      for (const { source, decl } of DECLARATIONS.filter(({ decl }) =>
        ["generator", "datasource"].includes(decl.kind),
      )) {
        const original = source.content.slice(decl.start, decl.end);
        const output = decl.members.find((member) => member.name === "output");
        const expectedHeader = output
          ? original.replace(
              output.text,
              output.text.replace(/"[^"]*"$/, `"../../prisma-${side}"`),
            )
          : original;
        expect(input).toContain(expectedHeader);
      }
    }
  });

  it("compiles every real model, retained field and boundary with attributed diagnostics", () => {
    for (const side of SIDES) {
      const own = metadata.models.filter(
        (model) => model.name in placement[side],
      );
      const opposite = metadata.models.filter(
        (model) => !(model.name in placement[side]),
      );
      const prefix = `../src/generated/prisma-${side}`;
      const header = [
        `import type { Prisma, PrismaClient } from "${prefix}/client.js";`,
        `import type * as Models from "${prefix}/models.js";`,
        `import type * as Enums from "${prefix}/enums.js";`,
        "declare const db: PrismaClient;",
        "declare const tx: Prisma.TransactionClient;",
      ];
      const positives = [...header];
      const negatives = [...header];
      const positiveIds: string[] = [];
      const negativeCases: { id: string; line: number; member: string }[] = [];
      const requiredPositive: string[] = [];
      const requiredNegative: string[] = [];
      function positive(id: string, statement: string) {
        positiveIds.push(id);
        positives.push(statement);
      }
      function negative(id: string, member: string, statement: string) {
        negativeCases.push({ id, member, line: negatives.length + 1 });
        negatives.push(statement);
      }
      for (const model of metadata.models) {
        const name = model.name;
        const delegate = name[0].toLowerCase() + name.slice(1);
        if (name in placement[side]) {
          for (const client of ["db", "tx"]) {
            requiredPositive.push(`${name}:${client}`);
            positive(
              `${name}:${client}`,
              `void ${client}.${delegate}.findMany();`,
            );
          }
          for (const [label, type] of [
            ["model", `Models.${name}Model`],
            ["payload", `Prisma.$${name}Payload`],
          ]) {
            requiredPositive.push(`${name}:${label}`);
            positive(
              `${name}:${label}`,
              `export type P${positiveIds.length} = ${type};`,
            );
          }
          for (const field of model.fields) {
            if (field.kind !== "object" || field.type in placement[side]) {
              requiredPositive.push(`${name}:select:${field.name}`);
              positive(
                `${name}:select:${field.name}`,
                `export const p${positiveIds.length}: Prisma.${name}Select = { ${field.name}: true };`,
              );
              if (field.kind !== "object") {
                requiredPositive.push(`${name}:payload:${field.name}`);
                positive(
                  `${name}:payload:${field.name}`,
                  `export type P${positiveIds.length} = Models.${name}Model["${field.name}"];`,
                );
              }
            } else {
              const survivingRelations = model.fields.filter(
                (value) =>
                  value.kind === "object" && value.type in placement[side],
              );
              for (const shape of [
                "select",
                "include",
                "where",
                "orderBy",
                "count",
                ...(VIEWS.has(name) ? [] : ["create", "update"]),
              ]) {
                requiredNegative.push(`${name}:${field.name}:${shape}`);
                let statement: string;
                let member = field.name;
                const key = `n${negativeCases.length}`;
                if (shape === "create" || shape === "update") {
                  const verb = shape === "create" ? "Create" : "Update";
                  negatives.push(
                    `declare const data${key}: Prisma.${name}${verb}Input; declare const where${key}: Prisma.${name}WhereUniqueInput;`,
                  );
                  statement = `export const ${key} = { ${shape === "update" ? `where: where${key},` : ""} data: { ...data${key}, ${field.name}: { connect: { id: "x" } } } } satisfies Prisma.${name}${verb}Args;`;
                } else if (shape === "count") {
                  if (!survivingRelations.some((value) => value.isList))
                    member = "_count";
                  statement = `export const ${key}: Prisma.${name}FindManyArgs = { select: { _count: { select: { ${field.name}: true } } } };`;
                } else {
                  if (shape === "include" && !survivingRelations.length)
                    member = "include";
                  const value =
                    shape === "select" || shape === "include" ? "true" : "{}";
                  statement = `export const ${key}: Prisma.${name}FindManyArgs = { ${shape}: { ${field.name}: ${value} } };`;
                }
                negative(`${name}:${field.name}:${shape}`, member, statement);
              }
            }
          }
          const keys = [
            ...(model.primaryKey
              ? [model.primaryKey as { name: string | null; fields: string[] }]
              : []),
            ...((model.uniqueIndexes ?? []) as {
              name: string | null;
              fields: string[];
            }[]),
          ].filter((key) => key.fields.length > 1);
          for (const key of keys) {
            const nameOfKey = key.name ?? key.fields.join("_");
            requiredPositive.push(`${name}:key:${nameOfKey}`);
            positive(
              `${name}:key:${nameOfKey}`,
              `export type K${positiveIds.length} = Prisma.${name}WhereUniqueInput["${nameOfKey}"];`,
            );
          }
          for (const { decl } of DECLARATIONS.filter(
            ({ decl }) => decl.name === name,
          )) {
            for (const field of decl.members.filter(
              (value) => value.unsupported,
            )) {
              requiredNegative.push(`${name}:unsupported:${field.name}`);
              negative(
                `${name}:unsupported:${field.name}`,
                field.name!,
                `export const u${negativeCases.length}: Prisma.${name}Select = { ${field.name}: true };`,
              );
            }
          }
        } else {
          for (const client of ["db", "tx"]) {
            requiredNegative.push(`${name}:${client}`);
            negative(
              `${name}:${client}`,
              delegate,
              `void ${client}.${delegate}.findMany();`,
            );
          }
          for (const [label, type, member] of [
            ["model", `Models.${name}Model`, `${name}Model`],
            ["payload", `Prisma.$${name}Payload`, `$${name}Payload`],
          ]) {
            requiredNegative.push(`${name}:${label}`);
            negative(
              `${name}:${label}`,
              member,
              `export type N${negativeCases.length} = ${type};`,
            );
          }
        }
      }
      for (const value of metadata.enums) {
        const id = `enum:${value.name}`;
        if (
          placement.networkEnums.includes(value.name) ===
          (side === "network")
        ) {
          requiredPositive.push(id);
          positive(
            id,
            `export type E${positiveIds.length} = Enums.${value.name};`,
          );
        } else {
          requiredNegative.push(id);
          negative(
            id,
            value.name,
            `export type E${negativeCases.length} = Enums.${value.name};`,
          );
        }
      }
      expect(own.length + opposite.length).toBe(metadata.models.length);
      assertSet(positiveIds, requiredPositive);
      assertSet(
        negativeCases.map((spec) => spec.id),
        requiredNegative,
      );
      expect(() => assertSet(positiveIds.slice(1), requiredPositive)).toThrow();
      const crossing = negativeCases.find((spec) =>
        spec.id.endsWith(":select"),
      )!;
      expect(() =>
        assertSet(
          negativeCases
            .filter((spec) => spec !== crossing)
            .map((spec) => spec.id),
          requiredNegative,
        ),
      ).toThrow();
      console.log(
        JSON.stringify({
          side,
          models: own.length,
          positiveCases: positiveIds.length,
          negativeCases: negativeCases.length,
        }),
      );
      const probe = path.join(base, `.candidate-probes-${side}`);
      try {
        const result = runTscCheck(base, probe, {
          "positive.ts": positives.join("\n"),
          "negative.ts": negatives.join("\n"),
        });
        expect(result.status).not.toBe(0);
        expect(
          result.diagnostics.filter((diag) => diag.file !== "negative.ts"),
          result.raw,
        ).toEqual([]);
        assertSet(
          [...new Set(result.diagnostics.map((diag) => String(diag.line)))],
          negativeCases.map((spec) => String(spec.line)),
        );
        for (const spec of negativeCases) {
          const diagnostics = result.diagnostics.filter(
            (diag) => diag.line === spec.line,
          );
          expect(
            diagnostics.some(
              (diag) =>
                [
                  "TS2339",
                  "TS2551",
                  "TS2694",
                  "TS2724",
                  "TS2353",
                  "TS2561",
                ].includes(diag.code) && diag.message.includes(spec.member),
            ),
            spec.id + "\n" + result.raw,
          ).toBe(true);
        }
      } finally {
        rmSync(probe, { recursive: true, force: true });
      }
    }
  });

  it("checks candidate presence, exact enum sets and prepared-input mutations", () => {
    const root = makeCopy();
    const probe = path.join(root, "probe");
    const absent = runTscCheck(root, probe, {
      "presence.ts":
        'import type {PrismaClient} from "../src/generated/prisma-network/client.js"; export type Client = PrismaClient;',
    });
    expect(absent.status).not.toBe(0);
    expect(
      absent.diagnostics.some(
        (diag) =>
          diag.code === "TS2307" && diag.message.includes("prisma-network"),
      ),
    ).toBe(true);
    generateClientCandidates(root);
    const present = runTscCheck(root, probe, {
      "presence.ts":
        'import type {PrismaClient} from "../src/generated/prisma-network/client.js"; export type Client = PrismaClient;',
    });
    expect(present.diagnostics, present.raw).toEqual([]);
    const input = path.join(
      root,
      "src/generated/client-inputs/network/schema.prisma",
    );
    const original = readFileSync(input, "utf8");
    const charge = scanSchema({ path: input, content: original }).find(
      (decl) => decl.name === "TaskEventCharge",
    )!;
    for (const [member, mutation] of [
      [
        "TaskEvent",
        original.slice(0, charge.end - 1) +
          "  event TaskEvent @relation(fields: [taskEventId], references: [id])\n" +
          original.slice(charge.end - 1),
      ],
      [
        "taskEventId",
        original.slice(0, charge.start) +
          original
            .slice(charge.start, charge.end)
            .replace(/^  taskEventId.*\n/m, "") +
          original.slice(charge.end),
      ],
    ]) {
      writeFileSync(input, mutation);
      const result = cli(root, "network", ["validate"]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(member);
    }
    const leaked = DECLARATIONS.find(
      ({ decl }) =>
        decl.kind === "enum" && !placement.networkEnums.includes(decl.name),
    )!;
    writeFileSync(
      input,
      original +
        "\n" +
        leaked.source.content.slice(leaked.decl.start, leaked.decl.end),
    );
    expect(cli(root, "network", ["generate"]).status).toBe(0);
    const enums = readFileSync(
      path.join(candidate(root, "network"), "enums.ts"),
      "utf8",
    );
    expect(enums).toContain(`export const ${leaked.decl.name}`);
    expect(
      [...enums.matchAll(/^export const (\w+) =/gm)]
        .map((match) => match[1])
        .sort(),
    ).not.toEqual([...placement.networkEnums].sort());
    writeFileSync(input, original);
    const config = path.join(root, "prisma.network.config.ts");
    const correct = readFileSync(config, "utf8");
    for (const wrong of [
      "src/generated/client-inputs/shared/schema.prisma",
      "prisma",
    ]) {
      writeFileSync(
        config,
        correct.replace(
          "src/generated/client-inputs/network/schema.prisma",
          wrong,
        ),
      );
      rmSync(candidate(root, "network"), { recursive: true, force: true });
      expect(cli(root, "network", ["generate"]).status).toBe(0);
      expect(existsSync(candidate(root, "network"))).toBe(false);
    }
    writeFileSync(config, correct);
    generateClientCandidates(root);
    for (const side of SIDES)
      expect(
        diffFileMaps(
          clean[side].files,
          hashDirectory(candidate(root, side)).files,
        ),
      ).toEqual([]);
  });

  it("generates deterministic clients and confines real mixed-file scalar edits to their owner", () => {
    for (const side of SIDES) {
      const root = makeCopy();
      generateClientCandidates(root);
      expect(
        diffFileMaps(
          hashDirectory(candidate(root, side)).files,
          clean[side].files,
        ),
      ).toEqual([]);
      const other = side === "shared" ? "network" : "shared";
      const name = side === "shared" ? "Session" : "Job";
      const file = path.join(root, "prisma/schema.prisma");
      const content = readFileSync(file, "utf8");
      const decl = scanSchema({ path: file, content }).find(
        (value) => value.name === name,
      )!;
      writeFileSync(
        file,
        content.slice(0, decl.end - 1) +
          "  candidateProbe String?\n" +
          content.slice(decl.end - 1),
      );
      const derived = deriveClientSchemas(
        loadSchemaSources(path.join(root, "prisma")),
        placement,
      );
      publishClientSchemas(path.join(root, "schemas/client-subsets"), derived);
      generateClientCandidates(root);
      const changed = hashDirectory(candidate(root, side));
      expect(
        diffFileMaps(clean[side].files, changed.files).length,
      ).toBeGreaterThan(0);
      expect(
        diffFileMaps(
          clean[other].files,
          hashDirectory(candidate(root, other)).files,
        ),
      ).toEqual([]);
      generateClientCandidates(root);
      expect(
        diffFileMaps(changed.files, hashDirectory(candidate(root, side)).files),
      ).toEqual([]);
      expect(
        diffFileMaps(
          clean[other].files,
          hashDirectory(candidate(root, other)).files,
        ),
      ).toEqual([]);
    }
  });

  it("selects explicit prepared inputs from either cwd and refuses every database command before URL access", () => {
    const root = makeCopy();
    const tripwire = path.join(root, "tripwire.mjs");
    writeFileSync(
      tripwire,
      'process.env = new Proxy(process.env, { get(target,key) { if (["DATABASE_URL","DATABASE_URL_UNPOOLED"].includes(key)) throw new Error("URL_ACCESS"); return target[key]; } });',
    );
    for (const side of SIDES) {
      const missing = cli(root, side, ["validate"]);
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain("file or directory not found");
    }
    generateClientCandidates(root);
    for (const side of SIDES)
      for (const cwd of [root, scratch]) {
        for (const command of [
          ["migrate", "dev"],
          ["migrate", "deploy"],
          ["migrate", "reset"],
          ["migrate", "status"],
          ["migrate", "diff"],
          ["migrate", "resolve"],
          ["db", "pull"],
          ["db", "push"],
          ["db", "seed"],
          ["db", "execute"],
        ]) {
          const result = cli(root, side, command, cwd, tripwire);
          expect(result.status).not.toBe(0);
          expect(result.stderr).toContain(
            "Client subsets allow only generate/validate",
          );
          expect(result.stderr).not.toContain("URL_ACCESS");
        }
        for (const command of ["generate", "validate"])
          expect(cli(root, side, [command], cwd).status).toBe(0);
      }
    const guard = path.join(root, "scripts/generation-only.ts");
    const original = readFileSync(guard, "utf8");
    writeFileSync(
      guard,
      "const early = process.env.DATABASE_URL;\n" + original,
    );
    const early = cli(root, "shared", ["migrate", "status"], root, tripwire);
    expect(early.stderr).toContain("URL_ACCESS");
    expect(early.stderr).not.toContain(
      "Client subsets allow only generate/validate",
    );
    writeFileSync(
      guard,
      original.replace(
        'if (command !== "generate" && command !== "validate")',
        "if (false)",
      ),
    );
    const unguarded = cli(
      root,
      "shared",
      ["migrate", "status"],
      root,
      tripwire,
    );
    expect(unguarded.stderr).not.toContain(
      "Client subsets allow only generate/validate",
    );
    writeFileSync(guard, original);
    expect(
      cli(root, "shared", ["migrate", "status"], root, tripwire).stderr,
    ).toContain("Client subsets allow only generate/validate");
  });

  it("fails on stale subsets before generation and repairs stale candidate files", () => {
    const root = makeCopy();
    const subset = path.join(root, "schemas/client-subsets/network.prisma");
    const content = readFileSync(subset, "utf8");
    writeFileSync(subset, content + "\n");
    const drift = run(root);
    expect(drift.status).not.toBe(0);
    expect(drift.stderr).toContain("network.prisma: derived schema drift");
    expect(existsSync(candidate(root, "shared"))).toBe(false);
    writeFileSync(subset, content);
    generateClientCandidates(root);
    writeFileSync(path.join(candidate(root, "shared"), "stale.ts"), "stale");
    expect(
      diffFileMaps(
        clean.shared.files,
        hashDirectory(candidate(root, "shared")).files,
      ),
    ).toEqual(["stale.ts"]);
    generateClientCandidates(root);
    expect(
      diffFileMaps(
        clean.shared.files,
        hashDirectory(candidate(root, "shared")).files,
      ),
    ).toEqual([]);
  });

  it("reports child failure and deterministic interruption, then recovers complete outputs", async () => {
    const root = makeCopy();
    const preload = path.join(root, "child-control.mjs");
    const marker = path.join(root, "ready");
    function control(mode: "fail" | "hold" | "skip" | "extra") {
      writeFileSync(
        preload,
        `import child from "node:child_process"; import { syncBuiltinESMExports } from "node:module"; import {writeFileSync} from "node:fs"; const original=child.execFileSync; child.execFileSync = function(bin,args,options) { if (args.some(arg => arg.endsWith("prisma.network.config.ts"))) { ${mode === "extra" ? `const result = original(bin,args,options); writeFileSync(${JSON.stringify(path.join(candidate(root, "network"), "stale.ts"))}, "stale"); return result;` : mode === "skip" ? "return Buffer.alloc(0);" : mode === "fail" ? 'throw new Error("CANDIDATE_CHILD_FAILURE");' : `writeFileSync(${JSON.stringify(marker)}, "ready"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);`} } return original(bin,args,options); }; syncBuiltinESMExports();`,
      );
    }
    control("skip");
    const skipped = run(root, preload);
    expect(skipped.status).not.toBe(0);
    expect(skipped.stdout).not.toContain("Generated both");
    expect(skipped.stderr).toContain("prisma-network");
    control("fail");
    const failed = run(root, preload);
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain("CANDIDATE_CHILD_FAILURE");
    expect(failed.stdout).not.toContain("Generated both");
    expect(existsSync(candidate(root, "shared"))).toBe(true);
    expect(existsSync(candidate(root, "network"))).toBe(false);
    control("extra");
    const extra = run(root, preload);
    expect(extra.status).not.toBe(0);
    expect(extra.stderr).toContain("network: incomplete candidate output");
    expect(extra.stdout).not.toContain("Generated both");
    control("hold");
    const child = spawn(
      process.execPath,
      [
        "--import",
        preload,
        "--import",
        TSX,
        path.join(root, "scripts/generate-client-candidates.ts"),
      ],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (data) => {
      output += data.toString();
    });
    const exited = new Promise((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal })),
    );
    let watcher: ReturnType<typeof watch> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    async function cleanup() {
      watcher?.close();
      clearTimeout(killTimer);
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    }
    onTestFinished(cleanup);
    try {
      await new Promise<void>((resolve, reject) => {
        function finish(error?: Error) {
          clearTimeout(timer);
          clearInterval(poll);
          watcher?.close();
          child.off("exit", handleExit);
          child.off("error", finish);
          if (error) reject(error);
          else resolve();
        }
        function checkMarker() {
          if (existsSync(marker)) finish();
        }
        function handleExit() {
          finish(
            existsSync(marker)
              ? undefined
              : new Error("Child exited before interruption marker"),
          );
        }
        watcher = watch(root, checkMarker);
        watcher.once("error", finish);
        const timer = setTimeout(
          () => finish(new Error("Missing interruption marker")),
          INTERRUPTION_MARKER_TIMEOUT_MS,
        );
        const poll = setInterval(checkMarker, 100);
        child.once("exit", handleExit);
        child.once("error", finish);
        checkMarker();
      });
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1_000);
      child.kill("SIGTERM");
      expect(await exited).toEqual({ code: null, signal: "SIGTERM" });
      expect(output).not.toContain("Generated both");
      expect(existsSync(candidate(root, "network"))).toBe(false);
    } finally {
      await cleanup();
    }
    generateClientCandidates(root);
    for (const side of SIDES)
      expect(
        diffFileMaps(
          clean[side].files,
          hashDirectory(candidate(root, side)).files,
        ),
      ).toEqual([]);
  });

  it("resolves production imports including aliases and transitive barrels", () => {
    const root = path.join(scratch, "inventory");
    mkdirSync(path.join(root, "src/generated/prisma-shared"), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          moduleResolution: "bundler",
          module: "esnext",
          paths: { "@/*": ["./src/*"] },
        },
      }),
    );
    writeFileSync(
      path.join(root, "src/generated/prisma-shared/client.ts"),
      "export interface Candidate {}",
    );
    writeFileSync(
      path.join(root, "src/barrel.ts"),
      'export type {Candidate} from "./generated/prisma-shared/client.js";',
    );
    symlinkSync(
      path.join(root, "src/barrel.ts"),
      path.join(root, "src/linked.ts"),
    );
    for (const statement of [
      'import type {Candidate} from "./generated/prisma-shared/client.js";',
      'import type {Candidate} from "@/barrel";',
      'export type Linked = import("./linked.js").Candidate;',
      'import candidate = require("./generated/prisma-shared/client.js");',
      'const candidate = require("./generated/prisma-shared/client.js");',
      'const candidate = await import("@/barrel");',
    ]) {
      writeFileSync(path.join(root, "src/entry.ts"), statement);
      expect(() =>
        assertNoCandidateImports(
          inventoryCandidateImports(root, ["src/entry.ts"]),
        ),
      ).toThrow("Production reaches candidates");
    }
    writeFileSync(path.join(root, "src/entry.ts"), "export interface Clear {}");
    assertNoCandidateImports(inventoryCandidateImports(root, ["src/entry.ts"]));
  });

  // Runs last: the live import scan reads the checkout's generated clients.
  it("leaves the checkout's generated clients untouched", () => {
    expect(checkoutGeneration()).toEqual(checkout);
  });
});
