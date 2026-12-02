import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "@typescript/typescript6";

export const CANDIDATE_INVENTORY_ROOTS = ["apps", "packages", "scripts"];

// Computed sites reviewed for this inventory; source changes require reclassification.
const COMPUTED_SITES: Record<string, { digest: string; reason: string }> = {
  "apps/apple/scripts/update-emoji-data.mjs": {
    digest: "5c1579a6d2278bd1cffcbe6634c4f1e57f924fffbb36dfe49c5b881076ec20ec",
    reason: "Tool: pinned emoticon dependency",
  },
  "apps/cli/src/cli/metadata.ts": {
    digest: "73a534e3640c644bd392d5de4c4e8abe3d3f55556839b00e019e2c66f2b828d9",
    reason: "Runtime: two literal package.json metadata paths",
  },
  "apps/core/scripts/ownerbench-world-check.mts": {
    digest: "ac7ad889bd017573c660d1b4709f330caa59a85b67a9f0245ed48528e3384ff3",
    reason: "Tool: optional user-supplied evaluation scripts",
  },
  "apps/core/scripts/write-openapi-snapshot.mts": {
    digest: "ce0f410319cd10c7a78502aec0259bacfb93a7eb6daa7b6f682283d9711cfa3a",
    reason: "Tool: literal Core route root, already inventoried",
  },
  "apps/core/vitest.config.ts": {
    digest: "f65a0496b1b1ec2261ac30a0bf00e66a9b754862b280fa1f3a7eea6ee6de436c",
    reason: "Test config: literal split-layout test helper",
  },
  "apps/web/docs/images/studio-headline-brand-font/render.ts": {
    digest: "2e62b2b0caa07948435b10ab2ed4e61096a096e18a312b5da07a6a16ec7becfe",
    reason: "Documentation tool: browser Blob renderer",
  },
  "scripts/agent-db/seed-auth-fixtures.mjs": {
    digest: "f4f038f821840eb4007d576244d5247c4e09e808edcd5a7c5ff52f748915729f",
    reason: "Fixture tool: Core dependency resolution",
  },
};

export function inventoryCandidateImports(root: string, files?: string[]) {
  const tracked =
    files ??
    execFileSync("git", ["ls-files", "-z", ...CANDIDATE_INVENTORY_ROOTS], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
  const modules = tracked.filter((file) => /\.[cm]?[jt]sx?$/.test(file));
  const exclusions = modules.filter((file) =>
    /(?:^|\/)(?:__tests__|__fixtures__|test|tests|e2e)(?:\/|$)|\.(?:test|spec|d)\.[cm]?[jt]sx?$/.test(
      file,
    ),
  );
  const excluded = new Set(exclusions);
  const roots = modules.filter((file) => !excluded.has(file));
  const configs = new Map<string, ts.CompilerOptions>();
  const edges: { from: string; specifier: string; to: string }[] = [];
  const unresolved: { from: string; specifier: string }[] = [];
  const computed: { from: string; expression: string }[] = [];
  const visited = new Set<string>();
  const forbidden: string[] = [];
  function options(filename: string): ts.CompilerOptions {
    const config = ts.findConfigFile(path.dirname(filename), ts.sys.fileExists);
    const key = config ?? "<no tsconfig: NodeNext tooling>";
    if (!configs.has(key)) {
      if (config) {
        const input = ts.readConfigFile(config, ts.sys.readFile);
        if (input.error) throw new Error(`Unreadable config ${config}`);
        const parsed = ts.parseJsonConfigFileContent(
          input.config,
          ts.sys,
          path.dirname(config),
        );
        if (parsed.errors.length) throw new Error(`Invalid config ${config}`);
        configs.set(key, parsed.options);
      } else
        configs.set(key, {
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          allowJs: true,
        });
    }
    return configs.get(key)!;
  }
  function visit(filename: string) {
    const real = realpathSync(filename);
    if (visited.has(real)) return;
    visited.add(real);
    const relative = path.relative(root, real).split(path.sep).join("/");
    if (/\/generated\/prisma-(?:shared|network)\//.test(real))
      forbidden.push(relative);
    if (
      real.includes(`${path.sep}node_modules${path.sep}`) ||
      !/\.[cm]?[jt]sx?$/.test(real)
    )
      return;
    const opts = options(filename);
    const source = ts.createSourceFile(
      filename,
      readFileSync(real, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    function resolve(
      specifier: string,
      mode: ts.ModuleKind.ESNext | ts.ModuleKind.CommonJS = ts.ModuleKind
        .ESNext,
    ) {
      if (specifier.startsWith("node:") || builtinModules.includes(specifier))
        return;
      const resolution = ts.resolveModuleName(
        specifier,
        filename,
        opts,
        ts.sys,
        undefined,
        undefined,
        mode,
      ).resolvedModule;
      if (!resolution) {
        unresolved.push({ from: relative, specifier });
        return;
      }
      const target = resolution.resolvedFileName;
      edges.push({
        from: relative,
        specifier,
        to: path.relative(root, realpathSync(target)).split(path.sep).join("/"),
      });
      visit(target);
    }
    function walk(node: ts.Node) {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      )
        resolve(node.moduleSpecifier.text);
      else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        node.moduleReference.expression &&
        ts.isStringLiteralLike(node.moduleReference.expression)
      )
        resolve(node.moduleReference.expression.text, ts.ModuleKind.CommonJS);
      else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      )
        resolve(node.argument.literal.text);
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      ) {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteralLike(argument))
          resolve(
            argument.text,
            node.expression.kind === ts.SyntaxKind.ImportKeyword
              ? ts.ModuleKind.ESNext
              : ts.ModuleKind.CommonJS,
          );
        else
          computed.push({ from: relative, expression: node.getText(source) });
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
  for (const file of roots) {
    if (!existsSync(path.join(root, file)))
      throw new Error(`Missing inventory root ${file}`);
    visit(path.join(root, file));
  }
  return {
    roots,
    exclusions,
    configs: [...configs.keys()].map((name) =>
      path.isAbsolute(name) ? path.relative(root, name) : name,
    ),
    visited: visited.size,
    edges,
    unresolved,
    computed: computed.map((site) => {
      const reviewed = COMPUTED_SITES[site.from];
      const digest = createHash("sha256")
        .update(readFileSync(path.join(root, site.from)))
        .digest("hex");
      return {
        ...site,
        classification: reviewed?.digest === digest ? reviewed.reason : null,
      };
    }),
    forbidden,
  };
}

export function assertNoCandidateImports(
  result: ReturnType<typeof inventoryCandidateImports>,
): void {
  if (result.forbidden.length)
    throw new Error(
      `Production reaches candidates: ${result.forbidden.join(", ")}`,
    );
  const relevant = result.unresolved.filter(
    ({ specifier }) =>
      /prisma-(shared|network)|client-inputs/.test(specifier) ||
      !/\.(?:css|woff2)(?:\?inline)?$|\.js\?raw$/.test(specifier),
  );
  const unclassified = result.computed.filter((site) => !site.classification);
  if (unclassified.length)
    throw new Error(
      `Unclassified computed imports: ${JSON.stringify(unclassified)}`,
    );
  if (relevant.length)
    throw new Error(`Unresolved candidate edges: ${JSON.stringify(relevant)}`);
}
