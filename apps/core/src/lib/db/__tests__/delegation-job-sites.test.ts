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
    const aliases = new Map<string, string>();
    function resolveDelegateObject(object: ts.Expression): string | undefined {
      if (ts.isPropertyAccessExpression(object)) return object.name.text;
      if (
        ts.isElementAccessExpression(object) &&
        ts.isStringLiteral(object.argumentExpression)
      ) {
        return object.argumentExpression.text;
      }
      if (ts.isIdentifier(object)) return aliases.get(object.text);
      return undefined;
    }
    function collectAliases(node: ts.Node) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const init = ts.isParenthesizedExpression(node.initializer)
          ? node.initializer.expression
          : node.initializer;
        const target = resolveDelegateObject(init);
        if (target && delegates.has(target))
          aliases.set(node.name.text, target);
      }
      ts.forEachChild(node, collectAliases);
    }
    collectAliases(ast);
    function walk(node: ts.Node) {
      let access: string | undefined;
      if (ts.isCallExpression(node)) {
        const op = node.expression;
        if (ts.isPropertyAccessExpression(op)) {
          const name = resolveDelegateObject(op.expression);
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
  expect(
    sites.filter((site) => site.endsWith(" | write delegationJobLink")).sort(),
  ).toEqual([
    ...Array(2).fill(
      "apps/core/src/services/soko-bot-runtime/decision-apply.ts | applyDecision | write delegationJobLink",
    ),
    "apps/core/src/services/soko-bot-runtime/decision-claim.ts | prepareDecision | write delegationJobLink",
  ]);
  await expect(sites.sort().join("\n")).toMatchFileSnapshot(
    "./delegation-job-sites.txt",
  );
}, 60000);

// Follow the actual argument at the call: an indirect where or spread can have
// extra fields even when it is assignable to the generated Prisma argument.
const argumentKeys = new Set([
  "where",
  "select",
  "include",
  "omit",
  "data",
  "create",
  "createMany",
  "update",
  "updateMany",
  "orderBy",
  "having",
  "cursor",
  "AND",
  "NOT",
  "OR",
  "is",
  "isNot",
  "some",
  "every",
  "none",
  "upsert",
  "connect",
  "connectOrCreate",
  "disconnect",
  "delete",
  "deleteMany",
  "set",
  "_count",
  "_min",
  "_max",
  "by",
  "distinct",
]);

function carriesColumn(
  checker: ts.TypeChecker,
  input: ts.Type,
  node: ts.Node,
  delegation: boolean,
  seen = [new Set<ts.Type>(), new Set<ts.Type>()],
): boolean {
  const visited = seen[Number(delegation)];
  if (visited.has(input)) return false;
  visited.add(input);
  if (input.isUnionOrIntersection())
    return input.types.some((part) =>
      carriesColumn(checker, part, node, delegation, seen),
    );
  if (input.flags & ts.TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(input);
    return (
      !!constraint && carriesColumn(checker, constraint, node, delegation, seen)
    );
  }
  if (checker.isArrayType(input) || checker.isTupleType(input))
    return checker
      .getTypeArguments(input as ts.TypeReference)
      .some((part) => carriesColumn(checker, part, node, delegation, seen));
  // The generated model declarations are checked separately below. Re-expanding their
  // recursive WhereInput graphs walks unrelated models and compiler-internal types.
  const alias = input.aliasSymbol ?? input.getSymbol();
  if (
    alias?.declarations?.some((decl) =>
      decl.getSourceFile().fileName.includes("/generated/prisma/"),
    )
  ) {
    return (
      delegation && ["jobId", "job"].some((key) => !!input.getProperty(key))
    );
  }
  if (!(input.flags & ts.TypeFlags.Object)) return false;
  for (const field of input.getProperties()) {
    const key = field.getName();
    const child = checker.getTypeOfSymbolAtLocation(field, node);
    if (
      delegation &&
      (key === "jobId" || key === "job") &&
      !(checker.getNonNullableType(child).flags & ts.TypeFlags.Never)
    )
      return true;
    const target = key === "delegations" || key === "sokoBotDelegations";
    if (target || argumentKeys.has(key)) {
      if (carriesColumn(checker, child, node, target || delegation, seen))
        return true;
    } else if (!delegation || ["jobLink", "turn", "task"].includes(key)) {
      // Through another model, its own Job and jobId fields are ordinary fields.
      if (carriesColumn(checker, child, node, key === "delegation", seen))
        return true;
    }
  }
  return false;
}

it("checks generated inputs and returns and every delegation argument, including indirect filters", async () => {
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
      (file.includes("/soko-bot-runtime/") ||
        /delegation/i.test(readFileSync(join(root, file), "utf8"))),
  );
  const control = join(core, "src/test-fixtures/column-control.ts");
  const host = ts.createCompilerHost(options, true);
  const read = host.readFile.bind(host);
  host.readFile = (file) =>
    file === control
      ? `
    import type {Prisma} from "@sokosumi/database";
    import type prisma from "@/lib/db/prisma";
    type Skip={readonly skip:unique symbol};
    type Where=Prisma.SokoBotDelegationWhereInput;
    type Exposed=Where & {jobId?:string | Skip};
    declare const prior:{sokoBotDelegation:{findMany(args:unknown):void}};
    declare const dbA:typeof prisma;
    declare const dbB:typeof prisma;
    declare const pick:boolean;
    declare const filter:Where | Exposed | Skip;
    declare const nested:{jobId:string};
    declare const xor:Prisma.XOR<{network:string;job?:never},{job:{id:string};network?:never}>;
    function control<T extends Exposed>(value:T){
      const aliasDelegation = prior.sokoBotDelegation;
      const condInput = (pick ? dbA : dbB).jobInput;
      prior.sokoBotDelegation.findMany({where:filter});
      prior.sokoBotDelegation.findMany({where:{OR:[{...nested}]}});
      prior.sokoBotDelegation.findMany({data:xor});
      prior.sokoBotDelegation.findMany({where:value});
      aliasDelegation.findMany({where:nested});
      (pick ? dbA : dbB).jobEvent.count();
      condInput.findMany();
    }
    type Current=Prisma.SokoBotDelegationGetPayload<{}>;
    type Nested=Prisma.SokoBotTurnGetPayload<{include:{delegations:true}}>;
    type ExposedPayload=Current & {jobId:string|null};
    type Permitted=Prisma.SokoBotDelegationGetPayload<{include:{jobLink:true}}>;
    type Inputs=[Prisma.SokoBotDelegationWhereInput,Prisma.SokoBotDelegationSelect,Prisma.SokoBotDelegationUncheckedCreateInput,Prisma.SokoBotDelegationUpdateInput,Prisma.SokoBotDelegationUncheckedUpdateInput];
    type CurrentJob=Prisma.JobInclude;
  `
      : read(file);
  const program = ts.createProgram(
    [...files.map((f) => join(root, f)), control],
    options,
    host,
  );
  const checker = program.getTypeChecker();
  const generated = program
    .getSourceFiles()
    .find((file) =>
      file.fileName.endsWith("/prisma/models/SokoBotDelegation.ts"),
    );
  expect(generated).toBeDefined();
  function assertGenerated(node: ts.Node) {
    if (ts.isPropertySignature(node))
      expect(node.name.getText()).not.toMatch(/^(?:jobId|job)$/);
    ts.forEachChild(node, assertGenerated);
  }
  assertGenerated(generated!);
  const fixture = program.getSourceFile(control)!;
  expect(
    program.getSemanticDiagnostics(fixture).map((d) => d.messageText),
  ).toEqual([]);
  const decisionInputs: string[] = [];
  const covered: string[] = [];
  const sites: string[] = [];
  for (const file of [...files, control]) {
    const ast =
      file === control ? fixture : program.getSourceFile(join(root, file));
    if (!ast) continue;
    function walk(node: ts.Node) {
      if (file === control && ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text;
        if (
          [
            "Current",
            "Nested",
            "ExposedPayload",
            "Permitted",
            "Inputs",
          ].includes(name)
        ) {
          expect(
            carriesColumn(
              checker,
              checker.getTypeFromTypeNode(node.type),
              node,
              name !== "Nested",
            ),
            name,
          ).toBe(name === "ExposedPayload");
        }
        if (name === "CurrentJob")
          expect(
            checker
              .getTypeFromTypeNode(node.type)
              .getProperty("sokoBotDelegations"),
          ).toBeUndefined();
      }
      if (ts.isCallExpression(node)) {
        const op = node.expression;
        if (ts.isIdentifier(op) && op.text === "delegationJobLink") {
          const arg = node.arguments[0],
            scope = checker.getTypeAtLocation(arg).getProperty("scope");
          const hireCallback = ts.findAncestor(
            node,
            (ancestor) =>
              ts.isPropertyAssignment(ancestor) &&
              ts.isIdentifier(ancestor.name) &&
              ancestor.name.text === "afterLocalJobCreate",
          );
          const inputWriter = ts.findAncestor(
            node,
            (ancestor) =>
              ts.isIfStatement(ancestor) &&
              ts.isBinaryExpression(ancestor.expression) &&
              ancestor.expression.operatorToken.kind ===
                ts.SyntaxKind.EqualsEqualsEqualsToken &&
              ancestor.expression.left.getText() === "decision.toolName" &&
              ts.isStringLiteral(ancestor.expression.right) &&
              ancestor.expression.right.text === "provide_job_input",
          );
          if (
            (hireCallback || inputWriter) &&
            file.endsWith("/decision-apply.ts")
          ) {
            const field = scope?.valueDeclaration;
            const source =
              field && ts.isPropertyAssignment(field) && field.initializer;
            expect(
              source &&
                ts.isPropertyAccessExpression(source) &&
                source.name.text === "scope",
            ).toBe(true);
            if (source && ts.isPropertyAccessExpression(source)) {
              const binding = checker.getSymbolAtLocation(
                source.expression,
              )?.valueDeclaration;
              expect(
                binding &&
                  ts.isBindingElement(binding) &&
                  binding.name.getText() === "actionContext" &&
                  ts.isVariableDeclaration(binding.parent.parent) &&
                  binding.parent.parent.initializer?.getText() === "context",
              ).toBe(true);
            }
          } else {
            const network =
              scope &&
              checker
                .getTypeOfSymbolAtLocation(scope, arg)
                .getProperty("network");
            expect(
              network &&
                checker.typeToString(
                  checker.getTypeOfSymbolAtLocation(network, arg),
                ),
            ).toBe('"mainnet"');
          }
        }
        if (ts.isPropertyAccessExpression(op)) {
          const object = op.expression;
          const objType = checker.getTypeAtLocation(object);
          const objParts = objType.isUnion() ? objType.types : [objType];
          const propDecls = [
            ...(checker.getSymbolAtLocation(op.name)?.declarations ?? []),
            ...objParts.flatMap(
              (part) => part.getProperty(op.name.text)?.declarations ?? [],
            ),
          ];
          const declaredInModel = (model: string) =>
            propDecls.some((decl) =>
              decl
                .getSourceFile()
                .fileName.endsWith(`/prisma/models/${model}.ts`),
            );
          const syntacticName = ts.isPropertyAccessExpression(object)
            ? object.name.text
            : ts.isElementAccessExpression(object) &&
                ts.isStringLiteral(object.argumentExpression)
              ? object.argumentExpression.text
              : undefined;
          const aliasInit =
            ts.isIdentifier(object) &&
            checker.getSymbolAtLocation(object)?.valueDeclaration &&
            ts.isVariableDeclaration(
              checker.getSymbolAtLocation(object)!.valueDeclaration!,
            )
              ? (
                  checker.getSymbolAtLocation(object)!
                    .valueDeclaration as ts.VariableDeclaration
                ).initializer
              : undefined;
          const aliasName =
            aliasInit && ts.isPropertyAccessExpression(aliasInit)
              ? aliasInit.name.text
              : undefined;
          const name =
            syntacticName ??
            aliasName ??
            (declaredInModel("SokoBotDelegation")
              ? "sokoBotDelegation"
              : undefined);
          if (file === control || file.includes("/soko-bot-runtime/")) {
            for (const model of ["JobInput", "JobEvent"]) {
              if (declaredInModel(model)) {
                const entry = `${file.split("/").at(-1)} | ${enclosing(node)} | ${model}.${op.name.text}`;
                if (file === control) covered.push(entry);
                else decisionInputs.push(entry);
              }
            }
          }
          const prisma = propDecls.some((decl) =>
            decl.getSourceFile().fileName.includes("/prisma/models/"),
          );
          const arg = node.arguments[0];
          if (
            arg &&
            (name === "sokoBotDelegation" ||
              declaredInModel("SokoBotDelegation") ||
              (name && prisma))
          ) {
            const isDelegation =
              name === "sokoBotDelegation" ||
              declaredInModel("SokoBotDelegation");
            if (
              carriesColumn(
                checker,
                checker.getTypeAtLocation(arg),
                arg,
                isDelegation,
              )
            ) {
              if (file === control) covered.push(arg.getText());
              else
                sites.push(
                  `${file} | ${enclosing(node)} | ${name ?? "prisma"}.${op.name.text} delegation argument`,
                );
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(ast);
  }
  expect(decisionInputs.sort()).toEqual([
    "decision-apply.ts | applyDecision | JobEvent.findFirst",
    "decision-apply.ts | applyDecision | JobInput.create",
    "decision-apply.ts | applyDecision | JobInput.findUnique",
    "decision-apply.ts | applyDecision | JobInput.findUnique",
    "decision-claim.ts | prepareDecision | JobInput.findUnique",
    "decision-claim.ts | prepareDecision | JobInput.findUnique",
  ]);
  expect(covered).toHaveLength(7);
  expect(sites).toEqual([]);
  await expect(sites.join("\n")).toMatchFileSnapshot(
    "./delegation-job-columns.txt",
  );
}, 60000);
