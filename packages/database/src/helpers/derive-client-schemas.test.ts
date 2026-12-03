import {
  type ChildProcess,
  execFileSync,
  spawn,
  spawnSync,
} from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import placement from "../../prisma/network-tables.json" with { type: "json" };
import {
  captureDatamodel,
  checkClientSchemas,
  type Datamodel,
  deriveClientSchemas,
  loadSchemaSources,
  type Placement,
  publishClientSchemas,
  renderClientSchemas,
  renderGenerationConfig,
  type SchemaSource,
  scanSchema,
} from "../../scripts/derive-client-schemas.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURES = path.join(ROOT, "src/helpers/__fixtures__/prisma-subsets");
const OUTPUT = path.join(ROOT, "schemas/client-subsets");
const PRISMA = path.join(ROOT, "node_modules/.bin/prisma");
const SIDES = ["shared", "network"] as const;
// Every synchronous child is killed here: Vitest cannot interrupt a blocked test, so
// a hung child would otherwise outlive the 90 s and 180 s limits. Below the 90 s one.
const CHILD = { timeout: 40_000, killSignal: "SIGKILL" } as const;
const HEADER = readFileSync(
  path.join(FIXTURES, "headers/side-header.prisma"),
  "utf8",
).replace("__OUTPUT__", "./gen");

async function within<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what} timed out after ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function fixturePlacement(): Placement {
  return {
    shared: Object.fromEntries(
      [
        "Workspace",
        "TaskEvent",
        "CompetitorCheck",
        "SokoBotDelegation",
        "WorkspaceSummary",
      ].map((name) => [name, name]),
    ),
    network: Object.fromEntries(
      ["Job", "Transaction", "TaskEventCharge", "SokoBotDelegationJob"].map(
        (name) => [name, name],
      ),
    ),
    networkEnums: ["NetworkJobKind"],
  };
}

function projection(
  metadata: Datamodel,
  list: Placement,
  side: (typeof SIDES)[number],
) {
  return {
    ...metadata,
    indexes: metadata.indexes.filter((index) => index.model in list[side]),
    models: metadata.models
      .filter((model) => model.name in list[side])
      .map((model) => ({
        ...model,
        fields: model.fields
          .filter(
            (field) => field.kind !== "object" || field.type in list[side],
          )
          .map((field) => ({
            ...field,
            isReadOnly:
              field.isReadOnly &&
              model.fields.some(
                (relation) =>
                  relation.kind === "object" &&
                  relation.type in list[side] &&
                  (relation.relationFromFields ?? []).includes(field.name),
              ),
          })),
      })),
    enums: metadata.enums.filter(
      (value) =>
        list.networkEnums.includes(value.name) === (side === "network"),
    ),
  };
}

function checkProjection(
  sources: SchemaSource[],
  metadata: Datamodel,
  list: Placement,
  output: Record<(typeof SIDES)[number], string>,
): Record<(typeof SIDES)[number], Datamodel> {
  // Returned so a caller reuses each side's metadata instead of a second Prisma run.
  const captured = {} as Record<(typeof SIDES)[number], Datamodel>;
  for (const side of SIDES) {
    const derived = captureDatamodel([
      { path: "schema.prisma", content: HEADER + output[side] },
    ]);
    captured[side] = derived;
    expect(derived).toEqual(projection(metadata, list, side));
    const originals = sources.flatMap((source) =>
      scanSchema(source).filter(
        (decl) => decl.kind === "model" || decl.kind === "view",
      ),
    );
    const actual = scanSchema({
      path: `${side}.prisma`,
      content: output[side],
    });
    for (const decl of originals.filter((value) => value.name in list[side])) {
      const model = metadata.models.find((value) => value.name === decl.name)!;
      const retained = model.fields.filter(
        (field) => field.kind !== "object" || field.type in list[side],
      );
      const retainedNames = decl.members
        .filter(
          (member) =>
            member.name &&
            !member.unsupported &&
            (retained.some((field) => field.name === member.name) ||
              (member.ignored &&
                (!metadata.models.some((value) => value.name === member.type) ||
                  member.type in list[side]))),
        )
        .map((member) => member.name);
      const counterpart = actual.find((value) => value.name === decl.name)!;
      expect(
        counterpart.members
          .filter((member) => member.name && !member.unsupported)
          .map((member) => member.name),
      ).toEqual(retainedNames);
      for (const member of decl.members) {
        if (
          member.name &&
          !member.unsupported &&
          !retainedNames.includes(member.name)
        )
          continue;
        expect(
          counterpart.members.find(
            (value) => value.name === member.name && value.text === member.text,
          ),
          `${decl.name}.${member.name ?? "attribute"}`,
        ).toBeDefined();
      }
    }
  }
  return captured;
}

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

// Most cases run one to three Prisma generations: 1 to 12.6 s alone, up to 16.7 s in
// the package run, 44.8 s at load 15 (:534) and 37.2 s at load 40; 2x the worst.
describe("derived client-only schemas", { timeout: 90_000 }, () => {
  let scratch = "";
  let sources: SchemaSource[];
  let metadata: Datamodel;
  let output: Record<(typeof SIDES)[number], string>;

  // One Prisma metadata run, which captureDatamodel itself stops at 30 s; 2x that.
  beforeAll(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "sokosumi-derive-test-"));
    symlinkSync(
      path.join(ROOT, "node_modules"),
      path.join(scratch, "node_modules"),
    );
    writeFileSync(path.join(scratch, "package.json"), '{"type":"module"}');
    sources = loadSchemaSources(path.join(ROOT, "prisma"));
    metadata = captureDatamodel(sources);
    output = renderClientSchemas(sources, placement, metadata);
  }, 60_000);
  afterAll(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it("matches the tracked recursive input manifest and both committed outputs exactly", () => {
    const tracked = execFileSync(
      "git",
      ["ls-files", "--", "prisma/**/*.prisma", "prisma/*.prisma"],
      { cwd: ROOT, encoding: "utf8", ...CHILD },
    )
      .trim()
      .split("\n")
      .map((name) => name.slice("prisma/".length))
      .sort();
    expect(sources.map((source) => source.path)).toEqual(tracked);
    checkClientSchemas(OUTPUT, output);
    expect(renderClientSchemas(sources, placement, metadata)).toEqual(output);
    expect(
      renderClientSchemas([...sources].reverse(), placement, metadata),
    ).toEqual(output);
    expect(deriveClientSchemas(sources, placement)).toEqual(output);
  });

  it("derives byte-identical schemas when input files are supplied in reverse order", () => {
    const reversed = deriveClientSchemas([...sources].reverse(), placement);
    for (const side of SIDES)
      expect(Buffer.from(reversed[side])).toEqual(Buffer.from(output[side]));
  });

  it("retains every real scalar, key, attribute and same-side relation with exactly the projected metadata", () => {
    checkProjection(sources, metadata, placement, output);
  });

  it("accounts for all four Unsupported scalar spans and retains their attributes", () => {
    const exceptions = sources.flatMap((source) =>
      scanSchema(source).flatMap((decl) =>
        decl.members
          .filter((member) => member.unsupported)
          .map((member) => ({ source, decl, member })),
      ),
    );
    expect(exceptions).toHaveLength(4);
    for (const { decl, member } of exceptions) {
      const side = decl.name in placement.shared ? "shared" : "network";
      expect(output[side]).toContain(member.text);
      expect(
        metadata.models
          .find((model) => model.name === decl.name)!
          .fields.map((field) => field.name),
      ).not.toContain(member.name);
    }
  });

  it("keeps Unsupported scalars out of the combined and subset typed APIs", () => {
    const directory = path.join(scratch, "unsupported-api");
    mkdirSync(directory);
    symlinkSync(
      path.join(ROOT, "node_modules"),
      path.join(directory, "node_modules"),
    );
    writeFileSync(
      path.join(directory, "schema.prisma"),
      HEADER + output.shared,
    );
    writeFileSync(
      path.join(directory, "prisma.config.ts"),
      renderGenerationConfig("schema.prisma"),
    );
    const result = spawnSync(
      PRISMA,
      ["generate", "--config", path.join(directory, "prisma.config.ts")],
      { cwd: directory, encoding: "utf8", ...CHILD },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const exceptions = sources.flatMap((source) =>
      scanSchema(source).flatMap((decl) =>
        decl.members
          .filter((member) => member.unsupported)
          .map((member) => ({ decl, member })),
      ),
    );
    const lines = [
      `import type { Prisma as Combined } from ${JSON.stringify(path.join(ROOT, "src/generated/prisma/client.js"))};`,
      'import type { Prisma as Shared } from "./gen/client.js";',
    ];
    for (const { decl, member } of exceptions) {
      const scalar = metadata.models
        .find((model) => model.name === decl.name)!
        .fields.find((field) => field.kind === "scalar")!;
      for (const client of ["Combined", "Shared"]) {
        lines.push(
          `const valid${client}${decl.name}${member.name} = { ${scalar.name}: true } satisfies ${client}.${decl.name}Select;`,
        );
        lines.push(
          "// @ts-expect-error Unsupported scalars are outside the typed client API.",
          `const absent${client}${decl.name}${member.name} = { ${member.name}: true } satisfies ${client}.${decl.name}Select;`,
        );
      }
    }
    writeFileSync(path.join(directory, "probe.ts"), lines.join("\n"));
    const compiled = spawnSync(
      path.join(ROOT, "node_modules/.bin/tsc"),
      [
        "--noEmit",
        "--skipLibCheck",
        "--module",
        "NodeNext",
        "--target",
        "ES2023",
        path.join(directory, "probe.ts"),
      ],
      { cwd: directory, encoding: "utf8", ...CHILD },
    );
    expect(compiled.error).toBeUndefined();
    expect(compiled.status, compiled.stdout + compiled.stderr).toBe(0);
  });

  it("leaves failed publication detectable and permits a fresh complete run", () => {
    const directory = path.join(scratch, "publication");
    publishClientSchemas(directory, output);
    const changed = {
      shared: output.shared + "\n",
      network: output.network + "\n",
    };
    const originalRename = vi.mocked(renameSync).getMockImplementation()!;
    vi.mocked(renameSync)
      .mockImplementationOnce(originalRename)
      .mockImplementationOnce(() => {
        throw new Error("interrupted publication");
      });
    expect(() => publishClientSchemas(directory, changed)).toThrow(
      "interrupted publication",
    );
    expect(() => checkClientSchemas(directory, changed)).toThrow(
      "network.prisma",
    );
    publishClientSchemas(directory, changed);
    checkClientSchemas(directory, changed);
  });

  it("ignores abandoned staging directories during publication and drift checks", () => {
    const directory = path.join(scratch, "staging", "client-subsets");
    const abandoned = path.join(
      path.dirname(directory),
      ".client-subsets-stale",
    );
    mkdirSync(abandoned, { recursive: true });
    writeFileSync(path.join(abandoned, "shared.prisma"), "incomplete");
    publishClientSchemas(directory, output);
    checkClientSchemas(directory, output);
    expect(existsSync(abandoned)).toBe(true);
    expect(
      execFileSync(
        "git",
        ["check-ignore", "--", "schemas/.client-subsets-stale/shared.prisma"],
        { cwd: ROOT, encoding: "utf8", ...CHILD },
      ).trim(),
    ).toBe("schemas/.client-subsets-stale/shared.prisma");
  });

  it("never reports success or publishes when derivation is interrupted", async () => {
    const directory = path.join(scratch, "interruption");
    mkdirSync(path.join(directory, "scripts"), { recursive: true });
    mkdirSync(path.join(directory, "node_modules/.bin"), { recursive: true });
    mkdirSync(path.join(directory, "prisma"));
    writeFileSync(path.join(directory, "package.json"), '{"type":"module"}');
    copyFileSync(
      path.join(ROOT, "scripts/derive-client-schemas.ts"),
      path.join(directory, "scripts/derive-client-schemas.ts"),
    );
    writeFileSync(path.join(directory, "prisma/schema.prisma"), HEADER);
    writeFileSync(
      path.join(directory, "prisma/network-tables.json"),
      JSON.stringify(placement),
    );
    const outputDirectory = path.join(directory, "schemas/client-subsets");
    publishClientSchemas(outputDirectory, output);
    // fs.watch (macOS FSEvents) dropped or delayed this signal by over 30 s on a loaded Mac; a socket cannot.
    const server = createServer();
    let held: Socket | undefined;
    let child: ChildProcess | undefined;
    let groupKilled = false;
    // Once only: after the group empties, its numeric ID may be reused by a foreign group.
    const killGroup = () => {
      if (groupKilled || child?.pid === undefined) return;
      groupKilled = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    try {
      await within(
        new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        }),
        2_000,
        "loopback listener",
      );
      const { port } = server.address() as AddressInfo;
      writeFileSync(
        path.join(directory, "node_modules/.bin/prisma"),
        `#!/usr/bin/env node
import("node:net").then(net => {
const socket = net.connect(${port}, "127.0.0.1", () => socket.write(String(process.pid)));
// Held until the test closes the socket or dies, so it cannot outlive the test.
socket.on("close", () => process.exit(1));
socket.on("error", () => process.exit(1));
});
`,
        { mode: 0o755 },
      );
      const derive = spawn(
        process.execPath,
        [
          "--import",
          path.join(ROOT, "node_modules/tsx/dist/loader.mjs"),
          path.join(directory, "scripts/derive-client-schemas.ts"),
        ],
        {
          env: { ...process.env, TMPDIR: directory },
          stdio: ["ignore", "pipe", "pipe"],
          // Own process group, inherited by the fake Prisma, so cleanup kills both.
          detached: true,
        },
      );
      child = derive;
      let stdout = "";
      derive.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      // "exit" does not wait for stdio; "close" does, and a descendant holding the pipes can delay it.
      const exited = new Promise<NodeJS.Signals | null>((resolve) =>
        derive.once("exit", (_code, signal) => resolve(signal)),
      );
      const closed = new Promise<void>((resolve) =>
        derive.once("close", () => resolve()),
      );
      const ready = new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        derive.once("error", reject);
        derive.once("exit", () =>
          reject(new Error("derive exited before its held stage")),
        );
        server.once("connection", (socket) => {
          held = socket;
          socket.once("data", () => resolve());
        });
      });
      // Measured spawn-to-held: 250-350 ms alone and in a 2-worker package run.
      await within(ready, 10_000, "metadata child reaching its held stage");
      derive.kill("SIGKILL");
      const signal = await within(exited, 3_000, "derive exit");
      killGroup();
      await within(closed, 3_000, "derive stdio close after the group kill");
      expect(signal).toBe("SIGKILL");
      expect(stdout).not.toContain("Derived shared.prisma");
      checkClientSchemas(outputDirectory, output);
      // A descendant may publish just after the derive parent dies (a probe did at +250 ms); 1 s is four times that.
      // shortcut: a writer that left the process group can still write later than any wait, so this bounds only prompt late writes; upgrade to a completion barrier if derive ever spawns detached writers.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      checkClientSchemas(outputDirectory, output);
    } finally {
      killGroup();
      held?.destroy();
      server.close();
    }
  }, 20_000);

  it("refuses unplaced, duplicate and stale placement and dual-use enums", () => {
    const unplaced: Placement = structuredClone(placement);
    delete unplaced.shared.Workspace;
    expect(() => renderClientSchemas(sources, unplaced, metadata)).toThrow(
      "Workspace",
    );
    const duplicate = {
      ...placement,
      network: { ...placement.network, Workspace: "workspace" },
    };
    expect(() => renderClientSchemas(sources, duplicate, metadata)).toThrow(
      "Workspace",
    );
    const stale = {
      ...placement,
      shared: { ...placement.shared, MissingModel: "missing" },
    };
    expect(() => renderClientSchemas(sources, stale, metadata)).toThrow(
      "MissingModel",
    );
    const dual = structuredClone(metadata);
    const enumField = dual.models
      .flatMap((model) => model.fields)
      .find(
        (field) =>
          field.kind === "enum" && placement.networkEnums.includes(field.type),
      )!;
    dual.models
      .find((model) => model.name === "Workspace")!
      .fields.push({ ...enumField, name: "dualEnum" });
    expect(() => renderClientSchemas(sources, placement, dual)).toThrow(
      enumField.type,
    );
    expect(() =>
      renderClientSchemas(sources.slice(1), placement, metadata),
    ).toThrow();
  });

  it("detects changed, missing and extra outputs without repairing them", () => {
    const directory = path.join(scratch, "drift");
    mkdirSync(directory);
    for (const side of SIDES)
      writeFileSync(path.join(directory, `${side}.prisma`), output[side]);
    checkClientSchemas(directory, output);
    writeFileSync(path.join(directory, "shared.prisma"), output.shared + "\n");
    expect(() => checkClientSchemas(directory, output)).toThrow(
      "shared.prisma",
    );
    rmSync(path.join(directory, "shared.prisma"));
    expect(() => checkClientSchemas(directory, output)).toThrow();
    writeFileSync(path.join(directory, "shared.prisma"), output.shared);
    writeFileSync(path.join(directory, "extra.prisma"), "");
    expect(() => checkClientSchemas(directory, output)).toThrow("extra.prisma");
    rmSync(path.join(directory, "extra.prisma"));
  });

  for (const phase of ["current", "retired"]) {
    it(`derives ${phase} fixtures equal to C2 and isolates each side's scalar edits`, () => {
      const fixtureSources = SIDES.map((side) => ({
        path: `${side}.prisma`,
        content: readFileSync(
          path.join(FIXTURES, `${phase}/canonical-${side}.prisma`),
          "utf8",
        ),
      }));
      const input = [
        { path: "header.prisma", content: HEADER },
        ...fixtureSources,
      ];
      const canonical = captureDatamodel(input);
      const list = fixturePlacement();
      const rendered = renderClientSchemas(input, list, canonical);
      const captured = checkProjection(input, canonical, list, rendered);
      for (const side of SIDES) {
        const expected = captureDatamodel([
          {
            path: "schema.prisma",
            content:
              HEADER +
              readFileSync(
                path.join(FIXTURES, `${phase}/c2-${side}.prisma`),
                "utf8",
              ),
          },
        ]);
        expect(captured[side]).toEqual(expected);
        const changed = input.map((source) =>
          source.path === `${side}.prisma`
            ? {
                ...source,
                content: source.content.replace(
                  side === "shared" ? "model Workspace {" : "model Job {",
                  `${side === "shared" ? "model Workspace" : "model Job"} {\n  probe String?`,
                ),
              }
            : source,
        );
        const result = deriveClientSchemas(changed, list);
        expect(result[side]).not.toEqual(rendered[side]);
        expect(result[side === "shared" ? "network" : "shared"]).toEqual(
          rendered[side === "shared" ? "network" : "shared"],
        );
      }
    });
  }

  it("preserves multiline attributes, comments, escaped strings, views and partial indexes", () => {
    const input = [
      {
        path: "schema.prisma",
        content:
          HEADER +
          `
// { retained comment }
enum Unused {
  VALUE
}
model Parent {
  id String @id @default(uuid(7))
  /// Relation docs with } and {
  children Child[]
  label String? @default("escaped \\\" } {")
  @@index([label], where: { label: { not: null } })
}
model Child {
  id String @id
  parentId String @db.Uuid
  /// Crossing documentation stays ordinary
  parent Parent @relation(fields: [parentId], references: [id], onDelete: Cascade)
}
view Summary {
  id String @unique
}
`,
      },
    ];
    // Both scalar key columns use the same native type.
    input[0].content = input[0].content.replace(
      "id String @id @default(uuid(7))",
      "id String @id @default(uuid(7)) @db.Uuid",
    );
    const list = {
      shared: { Parent: "Parent", Summary: "Summary" },
      network: { Child: "Child" },
      networkEnums: [],
    };
    const canonical = captureDatamodel(input);
    const rendered = deriveClientSchemas(input, list);
    checkProjection(input, canonical, list, rendered);
    expect(rendered.shared).toContain("enum Unused");
    expect(rendered.network).toContain(
      "// Crossing documentation stays ordinary",
    );
    const multiline = input.map((source) => ({
      ...source,
      content: source.content.replace(
        "@relation(fields: [parentId], references: [id], onDelete: Cascade)",
        "@relation(\n // { comment in attribute }\n fields: [parentId],\n references: [id],\n onDelete: Cascade\n )",
      ),
    }));
    const spliced = renderClientSchemas(multiline, list, canonical);
    expect(spliced.network).toContain("// { comment in attribute }");
    expect(() => deriveClientSchemas(multiline, list)).toThrow(
      "Prisma metadata validation failed",
    );
    expect(rendered.network).not.toContain("/// Crossing");
    for (const bad of [
      "model A {",
      'model A {\n id String @default("broken)\n}',
      "type A {\n value String\n}",
    ]) {
      expect(() => scanSchema({ path: "bad.prisma", content: bad })).toThrow(
        "bad.prisma",
      );
    }
  });

  // 48 Prisma CLI runs: 30.6 s alone, 21 s beside a second package run, 59.3 s on Linux CI
  // (run 47092927577), 89.8 s in a package run at load 15 to 19; 180 s is 2x the 89.8 s.
  // Excluded: 245.9 s at load up to 50 with a second package run forced beside it, outside
  // the supported conditions. A limit of minutes would hide a real generator regression.
  it("uses generation-only test configs from the package and another cwd before URL access", () => {
    const commands = [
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
    ];
    for (const side of SIDES) {
      writeFileSync(
        path.join(scratch, `${side}.prisma`),
        HEADER + output[side],
      );
      const config = path.join(scratch, `${side}.config.ts`);
      const guard = renderGenerationConfig(`${side}.prisma`);
      // A URL getter is a deterministic tripwire; the guard must run first.
      const tripwire = path.join(scratch, "url-tripwire.mjs");
      writeFileSync(
        tripwire,
        'process.env = new Proxy(process.env, { get(target, key) { if (key === "DATABASE_URL" || key === "DATABASE_URL_UNPOOLED") throw new Error("URL_ACCESS"); return target[key]; } });',
      );
      writeFileSync(config, guard);
      for (const cwd of [ROOT, scratch]) {
        for (const command of commands) {
          const result = spawnSync(
            process.execPath,
            [
              "--import",
              tripwire,
              path.join(ROOT, "node_modules/prisma/build/index.js"),
              ...command,
              "--config",
              config,
            ],
            {
              cwd,
              encoding: "utf8",
              ...CHILD,
            },
          );
          expect(result.error).toBeUndefined();
          expect(result.status).not.toBe(0);
          expect(result.stderr).toContain(
            "Client subsets allow only generate/validate",
          );
          expect(result.stderr).not.toContain("URL_ACCESS");
        }
      }
      writeFileSync(config, guard);
      for (const cwd of [ROOT, scratch]) {
        for (const command of ["generate", "validate"]) {
          const result = spawnSync(PRISMA, [command, "--config", config], {
            cwd,
            encoding: "utf8",
            ...CHILD,
          });
          expect(result.error).toBeUndefined();
          expect(result.status, result.stderr).toBe(0);
        }
      }
    }
  }, 180_000);
});

// One Prisma generation per case: 2.9 s at most alone and loaded; one limit for all.
describe("ignored client schema fields", { timeout: 30_000 }, () => {
  let input: SchemaSource[];
  let metadata: Datamodel;
  const list: Placement = {
    shared: { Parent: "Parent", Child: "Child" },
    network: { Entry: "Entry" },
    networkEnums: [],
  };

  beforeAll(() => {
    input = [
      {
        path: "ignored.prisma",
        content:
          HEADER +
          `
model Parent {
  id String @id
  label String? @ignore
  children Child[] @ignore
  entries Entry[] @ignore
}
model Child {
  id String @id
  parentId String? @ignore
  parent Parent? @relation(fields: [parentId], references: [id]) @ignore
}
model Entry {
  id String @id
  parentId String? @ignore
  parent Parent? @relation(fields: [parentId], references: [id]) @ignore
}
`,
      },
    ];
    metadata = captureDatamodel(input);
  }, 30_000);

  it("retains ignored scalars and same-side relations verbatim", () => {
    const output = deriveClientSchemas(input, list);
    expect(output.shared).toContain("label String? @ignore");
    expect(output.shared).toContain("children Child[] @ignore");
    expect(output.shared).toContain("parentId String? @ignore");
    expect(output.shared).toContain(
      "parent Parent? @relation(fields: [parentId], references: [id]) @ignore",
    );
  });

  it("drops ignored crossing relations on both sides and retains their scalar key", () => {
    const output = deriveClientSchemas(input, list);
    expect(output.shared).not.toContain("entries Entry[] @ignore");
    expect(output.network).not.toContain("parent Parent?");
    expect(output.network).toContain("parentId String? @ignore");
  });

  it("rejects an unmarked field absent from Prisma metadata", () => {
    const unmarked = input.map((source) => ({
      ...source,
      content: source.content.replace(
        "children Child[] @ignore",
        "children Child[]",
      ),
    }));
    expect(() => renderClientSchemas(unmarked, list, metadata)).toThrow(
      "unexpected children",
    );
  });

  it("rejects model-level ignore explicitly", () => {
    const ignoredModel = input.map((source) => ({
      ...source,
      content: source.content.replace(
        "label String? @ignore",
        "label String? @ignore\n  @@ignore",
      ),
    }));
    expect(() => deriveClientSchemas(ignoredModel, list)).toThrow(
      "unsupported @@ignore on Parent",
    );
  });
});
