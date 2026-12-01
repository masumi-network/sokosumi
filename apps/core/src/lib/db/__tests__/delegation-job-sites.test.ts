import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../../..", import.meta.url));
const delegates = new Set(["sokoBotDelegation", "sokoBotDelegationJob"]);
const relations = new Set([
  "delegations",
  "sokoBotDelegations",
  "delegationJobs",
  "jobLink",
]);
const tables = new Set(["soko_bot_delegation", "soko_bot_delegation_job"]);

function enclosing(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name)
      return p.name.getText();
    if (
      ts.isVariableDeclaration(p) &&
      p.initializer &&
      (ts.isArrowFunction(p.initializer) ||
        ts.isFunctionExpression(p.initializer))
    )
      return p.name.getText();
  }
  return "(module)";
}

function productionFiles() {
  return execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "apps",
      "packages",
    ],
    { cwd: root, maxBuffer: 8_000_000 },
  )
    .toString()
    .split("\0")
    .filter(
      (file) =>
        /\.[cm]?tsx?$/.test(file) &&
        !/(?:\.(?:test|spec|d)\.|\/(?:__tests__|__fixtures__|test|tests|fixtures|test-fixtures|generated|\.agents|e2e)\/)/.test(
          file,
        ),
    );
}

it("tracks each delegation access by enclosing function and operation", async () => {
  const sites: string[] = [];
  for (const file of productionFiles()) {
    const source = readFileSync(join(root, file), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function walk(node: ts.Node) {
      let access: string | undefined;
      if (ts.isCallExpression(node)) {
        const op = node.expression;
        if (ts.isPropertyAccessExpression(op)) {
          const object = op.expression;
          const name = ts.isPropertyAccessExpression(object)
            ? object.name.text
            : ts.isElementAccessExpression(object) &&
                ts.isStringLiteral(object.argumentExpression)
              ? object.argumentExpression.text
              : undefined;
          if (name && delegates.has(name)) access = `${name}.${op.name.text}`;
        }
        if (ts.isIdentifier(op) && op.text === "delegationJobLink")
          access = "write delegationJobLink";
        for (const arg of node.arguments)
          if (ts.isStringLiteral(arg) && tables.has(arg.text))
            access = `${op.getText()}("${arg.text}")`;
      }
      if (
        (ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        relations.has(node.name.text)
      )
        access = `relation ${node.name.text}`;
      if (ts.isPropertyAccessExpression(node) && relations.has(node.name.text))
        access = `read .${node.name.text}`;
      if (access) sites.push(`${file} | ${enclosing(node)} | ${access}`);
      ts.forEachChild(node, walk);
    }
    walk(ast);
  }
  await expect(sites.sort().join("\n")).toMatchFileSnapshot(
    "./delegation-job-sites.txt",
  );
}, 60000);

// Prisma's conditional result type preserves the scalar type in a select, an
// include and a full row. Annotate that one scalar in the compiler's copy so
// a selected jobId can be distinguished from every other Job ID in Core.
it("tracks uses of the Prisma delegation Job column, including whole-row returns", async () => {
  const core = join(root, "apps/core");
  const config = ts.readConfigFile(
    join(core, "tsconfig.json"),
    ts.sys.readFile,
  );
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    core,
  );
  const files = productionFiles().filter(
    (file) =>
      file.startsWith("apps/core/") &&
      /delegation|jobId/i.test(readFileSync(join(root, file), "utf8")),
  );
  const host = ts.createCompilerHost(options, true);
  const read = host.readFile.bind(host);
  const marker = "__delegationJobColumn";
  let marked = false;
  host.readFile = (file) => {
    const source = read(file);
    if (!source || !file.endsWith("/prisma/models/SokoBotDelegation.ts"))
      return source;
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const payload = ast.statements.find(
      (node) =>
        ts.isTypeAliasDeclaration(node) &&
        node.name.text === "$SokoBotDelegationPayload",
    );
    if (!payload) throw new Error("Missing Prisma delegation payload");
    let field: ts.TypeNode | undefined;
    function findField(node: ts.Node) {
      if (ts.isPropertySignature(node) && node.name.getText() === "jobId")
        field = node.type;
      ts.forEachChild(node, findField);
    }
    findField(payload);
    if (!field) throw new Error("Missing Prisma delegation Job column type");
    marked = true;
    return (
      source.slice(0, field.getStart()) +
      `(string & { readonly ${marker}: unique symbol }) | null` +
      source.slice(field.end)
    );
  };
  const program = ts.createProgram(
    files.map((file) => join(root, file)),
    options,
    host,
  );
  const checker = program.getTypeChecker();
  const sites: string[] = [];
  function hasMarker(type: ts.Type) {
    return checker.getNonNullableType(type).getProperty(marker) !== undefined;
  }
  function carriesColumn(
    input: ts.Type,
    node: ts.Node,
    visited = new Set<ts.Type>(),
  ): boolean {
    const type = checker.getNonNullableType(input);
    if (visited.has(type)) return false;
    visited.add(type);
    if (type.isUnion())
      return type.types.some((part) => carriesColumn(part, node, visited));
    const iterable = checker.isArrayType(type) || checker.isTupleType(type);
    if (iterable)
      return checker
        .getTypeArguments(type as ts.TypeReference)
        .some((part) => carriesColumn(part, node, visited));
    const job = type.getProperty("jobId");
    if (job && hasMarker(checker.getTypeOfSymbolAtLocation(job, node)))
      return true;
    const children = type.getProperty("delegations");
    return (
      !!children &&
      carriesColumn(
        checker.getTypeOfSymbolAtLocation(children, node),
        node,
        visited,
      )
    );
  }
  for (const file of files) {
    const ast = program.getSourceFile(join(root, file));
    if (!ast) continue;
    function walk(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "delegationJobLink"
      ) {
        const scopeArg = node.arguments[0];
        const scope = checker.getTypeAtLocation(scopeArg).getProperty("scope");
        const scopeType =
          scope && checker.getTypeOfSymbolAtLocation(scope, scopeArg);
        const network = scopeType?.getProperty("network");
        expect(
          network &&
            checker.typeToString(
              checker.getTypeOfSymbolAtLocation(network, scopeArg),
            ),
          `${file} | ${enclosing(node)} | paid delegation writer`,
        ).toBe('"mainnet"');
      }
      const field = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) &&
            ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : null;
      if (
        ts.isPropertyAssignment(node) &&
        (node.name.getText() === "jobId" || node.name.getText() === "job") &&
        ts.isObjectLiteralExpression(node.parent)
      ) {
        const type = checker.getContextualType(node.parent);
        const symbol =
          type &&
          checker.getNonNullableType(type).getProperty(node.name.getText());
        if (
          symbol?.declarations?.some((declaration) =>
            declaration
              .getSourceFile()
              .fileName.endsWith("/prisma/models/SokoBotDelegation.ts"),
          )
        )
          sites.push(
            `${file} | ${enclosing(node)} | delegation argument ${node.name.getText()}`,
          );
      }
      if (field === "jobId" && hasMarker(checker.getTypeAtLocation(node)))
        sites.push(`${file} | ${enclosing(node)} | read delegation Job column`);
      if (
        ts.isBindingElement(node) &&
        (node.propertyName ?? node.name).getText() === "jobId" &&
        hasMarker(checker.getTypeAtLocation(node.name))
      )
        sites.push(`${file} | ${enclosing(node)} | bind delegation Job column`);
      const result = ts.isReturnStatement(node)
        ? node.expression
        : ts.isArrowFunction(node) && !ts.isBlock(node.body)
          ? node.body
          : undefined;
      if (result) {
        const type = checker.getTypeAtLocation(result);
        if (carriesColumn(checker.getAwaitedType(type) ?? type, result))
          sites.push(
            `${file} | ${enclosing(result)} | return delegation Job column`,
          );
      }
      ts.forEachChild(node, walk);
    }
    walk(ast);
  }
  expect(marked).toBe(true);
  await expect(sites.sort().join("\n")).toMatchFileSnapshot(
    "./delegation-job-columns.txt",
  );
}, 60000);
