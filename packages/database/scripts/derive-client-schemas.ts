import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface SchemaSource {
  path: string;
  content: string;
}
export interface Placement {
  shared: Record<string, string>;
  network: Record<string, string>;
  networkEnums: string[];
}
interface Field {
  name: string;
  kind: string;
  type: string;
  isReadOnly?: boolean;
  relationFromFields?: string[];
  relationToFields?: string[];
  [key: string]: unknown;
}
export interface Datamodel {
  indexes: { model: string; [key: string]: unknown }[];
  models: { name: string; fields: Field[]; [key: string]: unknown }[];
  enums: { name: string; [key: string]: unknown }[];
}
interface Token {
  text: string;
  start: number;
  end: number;
  comment?: boolean;
}
interface Member {
  name: string | null;
  start: number;
  end: number;
  text: string;
  unsupported: boolean;
  ignored: boolean;
  type: string;
}
interface Declaration {
  kind: string;
  name: string;
  start: number;
  end: number;
  leadingStart: number;
  members: Member[];
}
type Side = "shared" | "network";
type Subsets = Record<Side, string>;
const SIDES: Side[] = ["shared", "network"];
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRISMA_BIN = path.join(PACKAGE_ROOT, "node_modules/.bin/prisma");
const COMMAND = "pnpm exec tsx scripts/derive-client-schemas.ts";
const GENERATED = `// Generated from prisma/*.prisma and prisma/network-tables.json. Do not edit.\n// Run from packages/database: ${COMMAND}\n`;

function fail(source: SchemaSource, message: string): never {
  throw new Error(`${source.path}: ${message}`);
}
function word(char: string): boolean {
  return (
    Boolean(char) &&
    ((char >= "a" && char <= "z") ||
      (char >= "A" && char <= "Z") ||
      (char >= "0" && char <= "9") ||
      char === "_")
  );
}
function tokens(source: SchemaSource): Token[] {
  const text = source.content;
  const result: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const start = i;
    const char = text[i];
    if (char.trim() === "") {
      i++;
      continue;
    }
    let comment = false;
    if (char === "/" && text[i + 1] === "/") {
      comment = true;
      while (i < text.length && text[i] !== "\n") i++;
    } else if (char === "/" && text[i + 1] === "*") {
      comment = true;
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      if (i === text.length) fail(source, "unterminated comment");
      i += 2;
    } else if (char === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\n" || text[i] === "\r")
          fail(source, "unterminated string");
        if (text[i] === "\\") i++;
        i++;
      }
      if (i >= text.length) fail(source, "unterminated string");
      i++;
    } else if (word(char)) {
      while (word(text[i])) i++;
    } else {
      if (!"{}()[]@?.:,=+-*/!<>|&".includes(char))
        fail(source, `unsupported token at ${i}`);
      i++;
    }
    result.push({ text: text.slice(start, i), start, end: i, comment });
  }
  return result;
}
function balancedEnd(
  source: SchemaSource,
  list: Token[],
  start: number,
): number {
  const closing: Record<string, string> = { "{": "}", "[": "]", "(": ")" };
  const stack: string[] = [];
  for (let i = start; i < list.length; i++) {
    const value = list[i].text;
    if (closing[value]) stack.push(closing[value]);
    else if (["}", "]", ")"].includes(value)) {
      if (stack.pop() !== value)
        fail(source, `unbalanced delimiter at ${list[i].start}`);
      if (stack.length === 0) return i;
    }
  }
  return fail(source, "unclosed declaration or attribute");
}

/** Locate bounded declaration/member spans; Prisma decides their semantics. */
export function scanSchema(source: SchemaSource): Declaration[] {
  const list = tokens(source).filter((token) => !token.comment);
  const result: Declaration[] = [];
  let cursor = 0;
  let previousEnd = 0;
  while (cursor < list.length) {
    const first = list[cursor];
    const name = list[cursor + 1];
    const open = list[cursor + 2];
    if (
      !["model", "view", "enum", "generator", "datasource"].includes(
        first.text,
      ) ||
      !name ||
      !word(name.text[0]) ||
      open?.text !== "{"
    ) {
      fail(source, `unsupported declaration at ${first.start}`);
    }
    const endIndex = balancedEnd(source, list, cursor + 2);
    const members: Member[] = [];
    let memberIndex = cursor + 3;
    while (memberIndex < endIndex) {
      const startIndex = memberIndex;
      const start = list[startIndex];
      while (memberIndex < endIndex) {
        const token = list[memberIndex];
        if (["(", "[", "{"].includes(token.text))
          memberIndex = balancedEnd(source, list, memberIndex);
        const next = list[memberIndex + 1];
        const newLine =
          next &&
          source.content
            .slice(list[memberIndex].end, next.start)
            .includes("\n");
        memberIndex++;
        if (
          memberIndex === endIndex ||
          (newLine &&
            (next.text !== "@" || list[memberIndex + 1]?.text === "@"))
        )
          break;
      }
      const end = list[memberIndex - 1].end;
      if (
        start.text === "@" &&
        list[startIndex + 1]?.text === "@" &&
        list[startIndex + 2]?.text === "ignore"
      )
        fail(source, `unsupported @@ignore on ${name.text}`);
      members.push({
        name: start.text === "@" ? null : start.text,
        start: start.start,
        end,
        text: source.content.slice(start.start, end),
        type: list[startIndex + 1]?.text ?? "",
        ignored: list
          .slice(startIndex, memberIndex)
          .some(
            (token, index) =>
              token.text === "@" &&
              list[startIndex + index + 1]?.text === "ignore",
          ),
        unsupported:
          list[startIndex + 1]?.text === "Unsupported" &&
          list[startIndex + 2]?.text === "(",
      });
    }
    const end = list[endIndex].end;
    result.push({
      kind: first.text,
      name: name.text,
      start: first.start,
      end,
      leadingStart: previousEnd,
      members,
    });
    previousEnd = end;
    cursor = endIndex + 1;
  }
  return result;
}

function exactNames(label: string, actual: string[], expected: string[]): void {
  const seen = new Set<string>();
  for (const name of actual) {
    if (seen.has(name)) throw new Error(`${label}: duplicate ${name}`);
    seen.add(name);
  }
  const expectedSet = new Set(expected);
  const missing = expected.filter((name) => !seen.has(name));
  const extra = actual.filter((name) => !expectedSet.has(name));
  if (missing.length || extra.length)
    throw new Error(
      `${label}: missing ${missing.join(", ")}; unexpected ${extra.join(", ")}`,
    );
}

export function loadSchemaSources(directory: string): SchemaSource[] {
  const sources: SchemaSource[] = [];
  function walk(dir: string) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const item of entries) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile() && item.name.endsWith(".prisma"))
        sources.push({
          path: path.relative(directory, full).split(path.sep).join("/"),
          content: readFileSync(full, "utf8"),
        });
      else if (item.isSymbolicLink())
        throw new Error(`${full}: schema inputs must be regular files`);
    }
  }
  walk(directory);
  return sources.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

/** Test-local and scratch configs have no URL or migration history. */
export function renderGenerationConfig(schema: string): string {
  return `import { assertGenerationCommand } from ${JSON.stringify(path.join(PACKAGE_ROOT, "scripts/generation-only.ts"))};\nassertGenerationCommand();\nexport default { schema: ${JSON.stringify(schema)} };\n`;
}

// Official generator JSON-RPC, shared with the restricted-client proof.
export const DMMF_GENERATOR_SCRIPT = `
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

export function captureDatamodel(sources: SchemaSource[]): Datamodel {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "sokosumi-derive-meta-"));
  try {
    const schema = path.join(scratch, "prisma");
    mkdirSync(schema);
    for (const source of sources) {
      if (
        path.isAbsolute(source.path) ||
        source.path.split("/").includes("..") ||
        !source.path.endsWith(".prisma")
      )
        throw new Error(`invalid schema path ${source.path}`);
      const output = path.join(schema, source.path);
      mkdirSync(path.dirname(output), { recursive: true });
      writeFileSync(output, source.content);
    }
    writeFileSync(path.join(scratch, "dump-dmmf.mjs"), DMMF_GENERATOR_SCRIPT);
    if (sources.some((source) => source.path === "metadata.prisma"))
      throw new Error("metadata.prisma: reserved scratch generator filename");
    writeFileSync(
      path.join(schema, "metadata.prisma"),
      `generator dmmfDump {\n  provider = "node ${path.join(scratch, "dump-dmmf.mjs")}"\n  output = "../metadata"\n}\n`,
    );
    writeFileSync(
      path.join(scratch, "prisma.config.ts"),
      renderGenerationConfig("prisma"),
    );
    try {
      execFileSync(
        PRISMA_BIN,
        [
          "generate",
          "--generator",
          "dmmfDump",
          "--config",
          path.join(scratch, "prisma.config.ts"),
        ],
        { cwd: scratch, stdio: "pipe", timeout: 30_000 },
      );
    } catch {
      throw new Error(
        `Prisma metadata validation failed for ${sources.map((source) => source.path).join(", ")}`,
      );
    }
    return JSON.parse(
      readFileSync(path.join(scratch, "dmmf.json"), "utf8"),
    ) as Datamodel;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function removedField(
  source: SchemaSource,
  member: Member,
  previousEnd: number,
): { start: number; end: number; replacement: string } {
  const comments = tokens(source).filter(
    (token) =>
      token.comment && token.start >= previousEnd && token.end <= member.end,
  );
  // Documentation of removed navigation must not become the next field's docs.
  let start = comments[0]?.start ?? member.start;
  const lineStart = source.content.lastIndexOf("\n", start - 1) + 1;
  if (source.content.slice(lineStart, start).trim() === "") start = lineStart;
  const replacement = comments
    .map((token) =>
      token.text.startsWith("///") ? `//${token.text.slice(3)}` : token.text,
    )
    .join("\n");
  return { start, end: member.end, replacement };
}

export function renderClientSchemas(
  sources: SchemaSource[],
  placement: Placement,
  metadata: Datamodel,
): Subsets {
  exactNames(
    "input files",
    sources.map((source) => source.path),
    sources.map((source) => source.path),
  );
  const orderedSources = [...sources].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const declarations = orderedSources.flatMap((source) =>
    scanSchema(source).map((declaration) => ({ source, declaration })),
  );
  const models = declarations.filter(
    ({ declaration }) =>
      declaration.kind === "model" || declaration.kind === "view",
  );
  const enums = declarations.filter(
    ({ declaration }) => declaration.kind === "enum",
  );
  exactNames(
    "source models/views",
    models.map(({ declaration }) => declaration.name),
    metadata.models.map((model) => model.name),
  );
  exactNames(
    "source enums",
    enums.map(({ declaration }) => declaration.name),
    metadata.enums.map((value) => value.name),
  );
  exactNames(
    "placement",
    [...Object.keys(placement.shared), ...Object.keys(placement.network)],
    metadata.models.map((model) => model.name),
  );
  exactNames("networkEnums", placement.networkEnums, placement.networkEnums);
  for (const name of placement.networkEnums) {
    if (!metadata.enums.some((value) => value.name === name))
      throw new Error(`stale Network enum ${name}`);
  }
  const sideOf = (name: string): Side => {
    if (Object.hasOwn(placement.shared, name)) return "shared";
    if (Object.hasOwn(placement.network, name)) return "network";
    throw new Error(`unknown model/view ${name}`);
  };
  const enumUsers = new Map(
    metadata.enums.map((value) => [value.name, new Set<Side>()]),
  );
  const modelByName = new Map(
    metadata.models.map((model) => [model.name, model]),
  );
  for (const model of metadata.models) {
    for (const field of model.fields) {
      if (field.kind === "object") sideOf(field.type);
      if (field.kind === "enum") {
        const users = enumUsers.get(field.type);
        if (!users)
          throw new Error(
            `unknown enum ${model.name}.${field.name}: ${field.type}`,
          );
        users.add(sideOf(model.name));
      }
    }
  }
  for (const [name, users] of enumUsers) {
    if (users.size > 1) throw new Error(`dual-use enum ${name}`);
    const expectedSide = placement.networkEnums.includes(name)
      ? "network"
      : "shared";
    if (
      (users.size && !users.has(expectedSide)) ||
      (!users.size && expectedSide !== "shared")
    )
      throw new Error(`enum placement mismatch ${name}`);
  }
  const output: Record<Side, string[]> = {
    shared: [GENERATED],
    network: [GENERATED],
  };
  for (const { source, declaration: decl } of declarations) {
    if (decl.kind === "generator" || decl.kind === "datasource") continue;
    const edits: ReturnType<typeof removedField>[] = [];
    const side =
      decl.kind === "enum"
        ? placement.networkEnums.includes(decl.name)
          ? "network"
          : "shared"
        : sideOf(decl.name);
    if (decl.kind !== "enum") {
      const model = modelByName.get(decl.name);
      if (!model) fail(source, `missing metadata ${decl.name}`);
      exactNames(
        `${source.path}:${decl.name} fields`,
        decl.members.flatMap((member) =>
          member.name && !member.unsupported && !member.ignored
            ? [member.name]
            : [],
        ),
        model.fields.map((field) => field.name),
      );
      for (let i = 0; i < decl.members.length; i++) {
        const member = decl.members[i];
        if (
          member.unsupported &&
          metadata.models.some((owner) =>
            owner.fields.some(
              (field) =>
                field.kind === "object" &&
                sideOf(owner.name) !== sideOf(field.type) &&
                ((owner.name === decl.name &&
                  (field.relationFromFields ?? []).includes(member.name!)) ||
                  (field.type === decl.name &&
                    (field.relationToFields ?? []).includes(member.name!))),
            ),
          )
        )
          fail(source, `Unsupported crossing key ${decl.name}.${member.name}`);
        const field = model.fields.find((field) => field.name === member.name);
        if (field && field.type !== member.type)
          fail(source, `metadata type mismatch ${decl.name}.${member.name}`);
        if (
          (field?.kind === "object" ||
            (member.ignored && modelByName.has(member.type))) &&
          sideOf(member.type) !== side
        )
          edits.push(
            removedField(
              source,
              member,
              decl.members[i - 1]?.end ?? decl.start,
            ),
          );
      }
    } else {
      const enumMetadata = metadata.enums.find(
        (value) => value.name === decl.name,
      );
      const values = enumMetadata?.values as { name: string }[] | undefined;
      if (!values) fail(source, `missing enum values ${decl.name}`);
      exactNames(
        `${decl.name} values`,
        decl.members.flatMap((member) => (member.name ? [member.name] : [])),
        values.map((value) => value.name),
      );
    }
    let text = source.content.slice(decl.leadingStart, decl.end);
    for (const edit of edits.reverse())
      text =
        text.slice(0, edit.start - decl.leadingStart) +
        edit.replacement +
        text.slice(edit.end - decl.leadingStart);
    if (
      !declarations.some(
        (value) =>
          value.source === source && value.declaration.start > decl.start,
      )
    )
      text += source.content.slice(decl.end);
    output[side].push(text);
  }
  const rendered = {
    shared: output.shared.join("\n"),
    network: output.network.join("\n"),
  };
  for (const side of SIDES)
    if (!rendered[side].endsWith("\n")) rendered[side] += "\n";
  return rendered;
}

export function deriveClientSchemas(
  sources: SchemaSource[],
  placement: Placement,
): Subsets {
  for (const source of sources) scanSchema(source);
  const metadata = captureDatamodel(sources);
  const output = renderClientSchemas(sources, placement, metadata);
  const headers = sources.flatMap((source) =>
    scanSchema(source)
      .filter((decl) => decl.kind === "generator" || decl.kind === "datasource")
      .map((decl) => source.content.slice(decl.start, decl.end)),
  );
  for (const side of SIDES)
    captureDatamodel([
      {
        path: "schema.prisma",
        content: headers.join("\n") + "\n" + output[side],
      },
    ]);
  return output;
}

export function checkClientSchemas(directory: string, expected: Subsets): void {
  exactNames(
    "derived files",
    readdirSync(directory)
      .filter((name) => name !== "README.md")
      .sort(),
    SIDES.map((side) => `${side}.prisma`).sort(),
  );
  for (const side of SIDES) {
    const filename = `${side}.prisma`;
    if (readFileSync(path.join(directory, filename), "utf8") !== expected[side])
      throw new Error(`${filename}: derived schema drift; run ${COMMAND}`);
  }
}

export function publishClientSchemas(directory: string, output: Subsets): void {
  mkdirSync(path.dirname(directory), { recursive: true });
  const scratch = mkdtempSync(
    path.join(path.dirname(directory), ".client-subsets-"),
  );
  try {
    for (const side of SIDES)
      writeFileSync(path.join(scratch, `${side}.prisma`), output[side]);
    mkdirSync(directory, { recursive: true });
    for (const side of SIDES)
      renameSync(
        path.join(scratch, `${side}.prisma`),
        path.join(directory, `${side}.prisma`),
      );
    checkClientSchemas(directory, output);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const sources = loadSchemaSources(path.join(PACKAGE_ROOT, "prisma"));
  const placement = JSON.parse(
    readFileSync(path.join(PACKAGE_ROOT, "prisma/network-tables.json"), "utf8"),
  ) as Placement;
  const output = deriveClientSchemas(sources, placement);
  publishClientSchemas(
    path.join(PACKAGE_ROOT, "schemas/client-subsets"),
    output,
  );
  console.log("Derived shared.prisma and network.prisma");
}
