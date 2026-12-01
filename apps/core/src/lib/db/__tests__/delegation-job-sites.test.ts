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

it("tracks each delegation access by enclosing function and operation", async () => {
  const files = execFileSync(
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
    .split("\0");
  const sites: string[] = [];
  for (const file of files) {
    if (
      !/\.[cm]?tsx?$/.test(file) ||
      /(?:\.(?:test|spec|d)\.|\/(?:__tests__|__fixtures__|test|tests|fixtures|test-fixtures|generated|\.agents|e2e)\/)/.test(
        file,
      )
    )
      continue;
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
