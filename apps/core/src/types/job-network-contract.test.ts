import { globSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { beforeAll, describe, expect, it } from "vitest";
import router from "@/routes/v1/index";

const core = fileURLToPath(new URL("../..", import.meta.url));
const serializerFile = resolve(core, "src/types/job.ts");

// Each producer names its scope, response schema and behavioral proof.
const callers = [
  [
    "helpers/job.ts",
    "flattenJob",
    "networkScope.network",
    "JobSummary",
    "network-dto.postgres.test.ts",
    "readSplitJobPage",
    "job",
  ],
  [
    "helpers/job.ts",
    "flattenJob",
    "networkScope.network",
    "JobSummary",
    "network-dto.postgres.test.ts",
    "getUserJobs",
    "job",
  ],
  [
    "helpers/task.ts",
    "flattenJob",
    "projected JobWithNetwork",
    "JobSummary",
    "network-dto.postgres.test.ts",
    "mapTaskBase",
    "job",
  ],
  [
    "helpers/public-share.ts",
    "serializeJobDetails",
    '"mainnet"',
    "Job",
    "network-dto.postgres.test.ts",
    "getPublicSharedResourceByToken",
    "share.job",
  ],
  [
    "routes/v1/agents/[id]/jobs/post.ts",
    "flattenJob",
    "c.var.networkScope.network",
    "JobSummary",
    "agents/[id]/jobs/post.test.ts",
    "mount",
    "job",
  ],
  [
    "routes/v1/jobs/[id]/get.ts",
    "serializeJobDetails",
    "networkScope.network",
    "Job",
    "network-dto.postgres.test.ts",
    "mount",
    "job",
  ],
  [
    "routes/v1/jobs/[id]/patch.ts",
    "serializeJobDetails",
    "networkScope.network",
    "Job",
    "network-dto.postgres.test.ts",
    "mount",
    "job",
  ],
  [
    "routes/v1/jobs/[id]/refund/post.ts",
    "serializeJobDetails",
    "networkScope.network",
    "Job",
    "network-dto.postgres.test.ts",
    "mount",
    "updated",
  ],
  [
    "routes/v1/jobs/[id]/workspace/put.ts",
    "serializeJobDetails",
    "networkScope.network",
    "Job",
    "network-dto.postgres.test.ts",
    "mount",
    "existingJob",
  ],
  [
    "routes/v1/jobs/[id]/workspace/put.ts",
    "serializeJobDetails",
    "networkScope.network",
    "Job",
    "network-dto.postgres.test.ts",
    "mount",
    "updatedJob",
  ],
  [
    "routes/v1/tasks/[id]/jobs/get.ts",
    "flattenJob",
    "c.var.networkScope.network",
    "JobSummary",
    "network-dto.postgres.test.ts",
    "mount",
    "job",
  ],
  [
    "routes/v1/tasks/[id]/jobs/post.ts",
    "flattenJob",
    "c.var.networkScope.network",
    "JobSummary",
    "tasks/[id]/jobs/post.test.ts",
    "mount",
    "job",
  ],
  [
    "routes/v1/x402-job-route.ts",
    "flattenJob",
    "result.network",
    "JobSummary",
    "x402-job.postgres.test.ts",
    "x402JobResponse",
    "result.job",
  ],
] as const;

function program(extra?: string, oldProgram?: ts.Program) {
  const configPath = resolve(core, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    core,
  );
  const sources = globSync("src/**/*.ts", { cwd: core }).filter(
    (file) => !file.endsWith(".test.ts"),
  );
  const roots = sources.sort().map((file) => resolve(core, file));
  const host = ts.createCompilerHost(options);
  if (oldProgram) {
    // Hand back the base program's parsed files so only the probe is parsed.
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...args) =>
      oldProgram.getSourceFile(name) ?? read(name, ...args);
  }
  if (extra) {
    const path = resolve(core, "src/job-network-probe.ts");
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...args) =>
      name === path
        ? ts.createSourceFile(
            name,
            extra,
            options.target ?? ts.ScriptTarget.Latest,
            true,
          )
        : original(name, ...args);
    roots.push(path);
  }
  return ts.createProgram(roots, options, host, oldProgram);
}

function discover(sourceProgram: ts.Program) {
  const checker = sourceProgram.getTypeChecker();
  const source = sourceProgram.getSourceFile(serializerFile);
  if (!source) throw new Error("Job serializer source missing");
  const module = checker.getSymbolAtLocation(source);
  if (!module) throw new Error("Job serializer exports missing");
  const targets = new Map(
    checker
      .getExportsOfModule(module)
      .filter(
        (symbol) =>
          symbol.name === "flattenJob" || symbol.name === "serializeJobDetails",
      )
      .map((symbol) => [symbol, symbol.name]),
  );
  function resolved(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
    if (!symbol) return;
    if (symbol.flags & ts.SymbolFlags.Alias)
      return resolved(checker.getAliasedSymbol(symbol));
    const declaration = symbol.valueDeclaration;
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      ts.isIdentifier(declaration.initializer)
    ) {
      return resolved(checker.getSymbolAtLocation(declaration.initializer));
    }
    return symbol;
  }
  const candidateNames = new Set(["flattenJob", "serializeJobDetails"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const file of sourceProgram.getSourceFiles()) {
      if (!file.fileName.startsWith(resolve(core, "src"))) continue;
      function aliases(node: ts.Node) {
        let name: string | undefined;
        if (
          ts.isImportSpecifier(node) &&
          candidateNames.has((node.propertyName ?? node.name).text)
        )
          name = node.name.text;
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ts.isIdentifier(node.initializer) &&
          candidateNames.has(node.initializer.text)
        )
          name = node.name.text;
        if (name && !candidateNames.has(name)) {
          candidateNames.add(name);
          changed = true;
        }
        ts.forEachChild(node, aliases);
      }
      aliases(file);
    }
  }
  const found: {
    path: string;
    mapper: string;
    scope: string;
    owner: string;
    input: string;
  }[] = [];
  for (const file of sourceProgram.getSourceFiles()) {
    if (
      !file.fileName.startsWith(resolve(core, "src")) ||
      file.fileName.endsWith(".test.ts") ||
      file.fileName === serializerFile
    )
      continue;
    function visit(node: ts.Node) {
      if (ts.isIdentifier(node) && candidateNames.has(node.text)) {
        const symbol = resolved(checker.getSymbolAtLocation(node));
        const mapper = symbol && targets.get(symbol);
        if (
          mapper &&
          !ts.isImportSpecifier(node.parent) &&
          !ts.isExportSpecifier(node.parent)
        ) {
          const parent = node.parent;
          let container: ts.Node | undefined = parent;
          while (container && !ts.isFunctionDeclaration(container))
            container = container.parent;
          const owner =
            container && ts.isFunctionDeclaration(container)
              ? (container.name?.text ?? "anonymous")
              : "module";
          let input = "callback";
          // Both a direct call and a callback reference (including .map) are producers.
          if (ts.isCallExpression(parent)) {
            let scope = "unclassified callback";
            if (parent.expression === node) {
              const argument = parent.arguments[0];
              if (argument && ts.isCallExpression(argument))
                input = argument.arguments[0]?.getText(file) ?? "unclassified";
              else if (argument && ts.isAsExpression(argument))
                input = argument.expression.getText(file);
              else if (argument && ts.isObjectLiteralExpression(argument)) {
                const spread = argument.properties.find(ts.isSpreadAssignment);
                input = spread?.expression.getText(file) ?? "unclassified";
              }
              if (mapper === "serializeJobDetails") {
                scope = parent.arguments[1]?.getText(file) ?? "missing Network";
              } else {
                const input = parent.arguments[0];
                if (input && ts.isObjectLiteralExpression(input)) {
                  const property = input.properties.find(
                    (member) =>
                      ts.isPropertyAssignment(member) &&
                      member.name.getText(file) === "network",
                  );
                  scope =
                    property && ts.isPropertyAssignment(property)
                      ? property.initializer.getText(file)
                      : "missing Network";
                } else if (
                  input &&
                  ts.isAsExpression(input) &&
                  input.type.getText(file) === "JobWithNetwork"
                ) {
                  scope = "projected JobWithNetwork";
                }
              }
            }
            found.push({
              path: relative(resolve(core, "src"), file.fileName)
                .split("\\")
                .join("/"),
              mapper,
              scope,
              owner,
              input,
            });
          } else if (
            !ts.isVariableDeclaration(parent) &&
            !ts.isTypeQueryNode(parent)
          ) {
            found.push({
              path: relative(resolve(core, "src"), file.fileName)
                .split("\\")
                .join("/"),
              mapper,
              scope: "unclassified reference",
              owner,
              input,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return found;
}

// One compile: 4 s here, about 24 s on a loaded CI runner (6x, from the 64 s failing runs); limit is three times that.
const compileLimit = 75_000;

describe("Job response producer contract", () => {
  let base: ts.Program;
  beforeAll(() => {
    base = program();
  }, compileLimit);

  it(
    "classifies every compiler-resolved mapper call, alias and callback by its owning scope",
    () => {
      const found = discover(base);
      const expected = callers.map(
        ([path, mapper, scope, _schema, _proof, owner, input]) => ({
          path,
          mapper,
          scope,
          owner,
          input,
        }),
      );
      const sort = (items: typeof found) =>
        items.map((item) => JSON.stringify(item)).sort();
      expect(sort(found)).toEqual(sort(expected));
      for (const [, , , schema, proof] of callers) {
        expect(["Job", "JobSummary"]).toContain(schema);
        expect(proof.endsWith(".test.ts")).toBe(true);
      }
    },
    compileLimit,
  );

  it(
    "requires classification for an imported alias used as an array callback",
    () => {
      const found = discover(
        program(
          `import { flattenJob as renamed } from "./types/job";
export function extra(rows: Parameters<typeof renamed>[0][]) { return rows.map(renamed); }`,
          base,
        ),
      );
      expect(found).toContainEqual({
        path: "job-network-probe.ts",
        mapper: "flattenJob",
        scope: "unclassified callback",
        owner: "extra",
        input: "callback",
      });
      expect(found.length).toBe(callers.length + 1);
    },
    compileLimit,
  );

  it("reconciles all mounted Job DTO operations with the reviewed response table", () => {
    const document = router.getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "contract", version: "1" },
    });
    function containsJob(value: unknown, seen = new Set<string>()): boolean {
      if (!value || typeof value !== "object") return false;
      if (Array.isArray(value))
        return value.some((entry) => containsJob(entry, seen));
      const object = value as Record<string, unknown>;
      const ref = object.$ref;
      if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
        const name = ref.slice("#/components/schemas/".length);
        if (name === "Job" || name === "JobSummary") return true;
        if (seen.has(name)) return false;
        return containsJob(
          document.components?.schemas?.[name],
          new Set([...seen, name]),
        );
      }
      return Object.values(object).some((entry) => containsJob(entry, seen));
    }
    const operations = Object.entries(document.paths ?? {}).flatMap(
      ([path, methods]) =>
        Object.entries(methods ?? {}).flatMap(([method, operation]) =>
          operation &&
          typeof operation === "object" &&
          "responses" in operation &&
          containsJob(operation.responses)
            ? [`${method.toUpperCase()} ${path}`]
            : [],
        ),
    );
    expect(operations.sort()).toEqual(
      [
        "GET /admin/tasks/{id}",
        "GET /agents/{id}/jobs",
        "POST /agents/{id}/jobs",
        "POST /agents/{id}/x402-jobs",
        "GET /developer/tasks/{id}",
        "GET /jobs",
        "GET /jobs/{id}",
        "PATCH /jobs/{id}",
        "POST /jobs/{id}/refund",
        "PUT /jobs/{id}/workspace",
        "GET /share/{token}",
        "POST /tasks",
        "GET /tasks/{id}",
        "PATCH /tasks/{id}",
        "DELETE /tasks/{id}",
        "PUT /tasks/{id}/workspace",
        "POST /tasks/{id}/restore",
        "POST /tasks/{id}/move",
        "GET /tasks/{id}/jobs",
        "POST /tasks/{id}/jobs",
        "POST /tasks/{id}/x402-jobs",
      ].sort(),
    );
  });
});
