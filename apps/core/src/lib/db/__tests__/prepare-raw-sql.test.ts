import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqlTables } from "@sokosumi/database/sql-tables";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

import { findStatements, render } from "../../../../scripts/prepare-raw-sql";

const CORE_DIR = fileURLToPath(new URL("../../../..", import.meta.url));
const TABLES = createSqlTables({
  shared: "shared",
  mainnet: "mainnet",
  preprod: "preprod",
  preprodOn: true,
});

function renderSnippet(code: string) {
  const fileName = "/virtual/snippet.ts";
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    strict: true,
    noLib: true,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === fileName ? source : undefined),
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (name) => name === fileName,
    readFile: () => undefined,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    getDefaultLibFileName: () => "lib.d.ts",
  };
  const program = ts.createProgram([fileName], options, host);
  const checker = program.getTypeChecker();
  const { statements } = findStatements(source, checker);
  expect(statements).toHaveLength(1);
  return render(statements[0], checker, TABLES);
}

const PRELUDE = `
interface TemplateStringsArray extends ReadonlyArray<string> { readonly raw: ReadonlyArray<string>; }
interface Sql { readonly sql: string; }
declare const db: {
  $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  $queryRaw(query: Sql): Promise<unknown>;
};
declare function netFunction(network: "mainnet" | "preprod", fn: string): Sql;
declare const extra: Sql;
declare const id: string;
declare const network: "mainnet" | "preprod";
declare const fnName: string;
`;

describe("prepare-raw-sql netFunction resolution", () => {
  it("resolves the split-layout netFunction query in helpers/history.ts for PREPARE", () => {
    const config = ts.readConfigFile(
      resolve(CORE_DIR, "tsconfig.json"),
      ts.sys.readFile,
    );
    expect(config.error).toBeUndefined();
    const { options } = ts.parseJsonConfigFileContent(
      config.config,
      ts.sys,
      CORE_DIR,
    );
    const historyFile = resolve(CORE_DIR, "src/helpers/history.ts");
    const program = ts.createProgram([historyFile], options);
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(historyFile);
    expect(source).toBeDefined();

    const { statements } = findStatements(source!, checker);
    const netFunctionStatements = statements.filter((candidate) =>
      (candidate.template ?? candidate.node).getText().includes("netFunction"),
    );
    expect(netFunctionStatements).toHaveLength(1);

    const rendered = render(netFunctionStatements[0], checker, TABLES);
    expect(Array.isArray(rendered)).toBe(true);
    expect(rendered).toEqual([
      expect.stringContaining('"mainnet"."compute_history_job_status"'),
    ]);
  }, 30_000);

  it("resolves explicit preprod netFunction calls to the preprod schema", () => {
    const rendered = renderSnippet(
      `${PRELUDE}
      db.$queryRaw\`SELECT \${netFunction("preprod", "compute_history_job_status")}(\${id})\`;`,
    );
    expect(rendered).toEqual([
      'SELECT "preprod"."compute_history_job_status"($1)',
    ]);
  });

  it("fails instead of skipping silently when a statement with netFunction cannot be resolved", () => {
    expect(() =>
      renderSnippet(
        `${PRELUDE}
        db.$queryRaw\`SELECT \${netFunction(network, fnName)}(\${id})\`;`,
      ),
    ).toThrow(/netFunction/);

    expect(() =>
      renderSnippet(
        `${PRELUDE}
        db.$queryRaw\`SELECT \${netFunction(network, "compute_history_job_status")}(\${id}) \${extra}\`;`,
      ),
    ).toThrow(/netFunction/);

    expect(() =>
      renderSnippet(
        `${PRELUDE}
        db.$queryRaw(netFunction(network, "compute_history_job_status"));`,
      ),
    ).toThrow(/netFunction/);
  });
});
