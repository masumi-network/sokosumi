import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkClientSchemas,
  deriveClientSchemas,
  loadSchemaSources,
  type Placement,
  type SchemaSource,
  scanSchema,
} from "./derive-client-schemas.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SIDES = ["shared", "network"] as const;

export function renderCandidateInput(
  sources: SchemaSource[],
  subset: string,
  output: string,
): string {
  const headers = sources.flatMap((source) =>
    scanSchema(source)
      .filter((decl) => ["generator", "datasource"].includes(decl.kind))
      .map((decl) => ({ source, decl })),
  );
  const generators = headers.filter(({ decl }) => decl.kind === "generator");
  const datasources = headers.filter(({ decl }) => decl.kind === "datasource");
  if (
    generators.length !== 1 ||
    generators[0].decl.name !== "client" ||
    datasources.length !== 1
  )
    throw new Error("Expected one canonical client generator and datasource");
  return (
    headers
      .map(({ source, decl }) => {
        let text = source.content.slice(decl.start, decl.end);
        if (decl.kind === "generator") {
          const member = decl.members.find((value) => value.name === "output");
          if (!member) throw new Error("Canonical generator output is missing");
          const assignment = member.text.indexOf("=");
          const value = member.text.slice(assignment + 1).trim();
          if (
            assignment < 0 ||
            !value.startsWith('"') ||
            typeof JSON.parse(value) !== "string"
          )
            throw new Error("Expected a literal canonical generator output");
          const start = member.start - decl.start + member.text.indexOf(value);
          text =
            text.slice(0, start) +
            JSON.stringify(output) +
            text.slice(start + value.length);
        }
        return text;
      })
      .join("\n\n") +
    "\n\n" +
    subset
  );
}

export function generateClientCandidates(root = ROOT): void {
  const sources = loadSchemaSources(path.join(root, "prisma"));
  const placement = JSON.parse(
    readFileSync(path.join(root, "prisma/network-tables.json"), "utf8"),
  ) as Placement;
  const subsets = deriveClientSchemas(sources, placement);
  checkClientSchemas(path.join(root, "schemas/client-subsets"), subsets);
  // Drift fails before touching any existing candidate output.
  const inputs = path.join(root, "src/generated/client-inputs");
  const prepared = SIDES.map((side) => ({
    side,
    input: path.join(inputs, side, "schema.prisma"),
    output: path.join(root, `src/generated/prisma-${side}`),
    content: renderCandidateInput(
      sources,
      subsets[side],
      `../../prisma-${side}`,
    ),
  }));
  rmSync(inputs, { recursive: true, force: true });
  for (const { input, content } of prepared) {
    mkdirSync(path.dirname(input), { recursive: true });
    writeFileSync(input, content);
  }
  for (const { output } of prepared)
    rmSync(output, { recursive: true, force: true });
  for (const { side, output } of prepared) {
    execFileSync(
      path.join(ROOT, "node_modules/.bin/prisma"),
      [
        "generate",
        "--no-hints",
        "--config",
        path.join(root, `prisma.${side}.config.ts`),
      ],
      { cwd: root, stdio: "pipe", timeout: 60_000 },
    );
    const expected = [
      "browser.ts",
      "client.ts",
      "commonInputTypes.ts",
      "enums.ts",
      "models.ts",
      "internal/class.ts",
      "internal/prismaNamespace.ts",
      "internal/prismaNamespaceBrowser.ts",
      ...scanSchema({ path: `${side}.prisma`, content: subsets[side] })
        .filter((decl) => decl.kind === "model" || decl.kind === "view")
        .map((decl) => `models/${decl.name}.ts`),
    ].sort();
    const actual = readdirSync(output, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path
          .relative(output, path.join(entry.parentPath, entry.name))
          .split(path.sep)
          .join("/"),
      )
      .sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error(`${side}: incomplete candidate output`);
  }
}

if (import.meta.main) {
  generateClientCandidates();
  console.log("Generated both restricted client candidates");
}
