import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "@typescript/typescript6";

export const CANDIDATE_INVENTORY_ROOTS = ["apps", "packages", "scripts"];

// Computed sites reviewed for this inventory; source changes require reclassification.
// Each entry pins one occurrence of the exact call-expression text in its file, so
// unrelated edits and moved lines keep the review, while a changed argument, an added
// or duplicated call, or a new file needs one. It does not follow the bindings the
// call reads: a redirected variable initializer behind an unchanged call stays unseen.
const COMPUTED_SITES: { from: string; expression: string; reason: string }[] = [
  {
    from: "apps/apple/scripts/update-emoji-data.mjs",
    expression: "import(pathToFileURL(emoticonEntry).href)",
    reason: "Tool: pinned emoticon dependency",
  },
  {
    from: "apps/cli/src/cli/metadata.ts",
    expression: "require(fileURLToPath(packageUrl))",
    reason: "Runtime: two literal package.json metadata paths",
  },
  {
    from: "apps/core/scripts/hono-cli-app.ts",
    expression: "import(api)",
    reason: "Tool: literal Core src/api.ts, already inventoried",
  },
  {
    from: "apps/core/scripts/ownerbench-world-check.mts",
    expression: "import(\n    pathToFileURL(resolve(values.scripts)).href\n  )",
    reason: "Tool: optional user-supplied evaluation scripts",
  },
  {
    from: "apps/core/scripts/studio-image-evals-env.mts",
    expression:
      'import(\n    new URL("../../../scripts/local-env/bootstrap.mjs", import.meta.url).href\n  )',
    reason: "Tool: fixed local development environment sanitizer",
  },
  {
    from: "apps/core/scripts/write-openapi-snapshot.mts",
    expression:
      'import(\n  pathToFileURL(join(coreRoot, "src/routes/v1/index.ts")).href\n)',
    reason: "Tool: literal Core route root, already inventoried",
  },
  {
    from: "apps/core/vitest.config.ts",
    expression:
      'import(\n  new URL("./src/test/split-layout-pending.ts", import.meta.url).href\n)',
    reason: "Test config: literal split-layout test helper",
  },
  {
    from: "apps/web/docs/images/studio-headline-brand-font/render.ts",
    expression: "import(/* @vite-ignore */ moduleUrl)",
    reason: "Documentation tool: browser Blob renderer",
  },
  {
    from: "scripts/agent-db/seed-auth-fixtures.mjs",
    expression: "import(resolved)",
    reason: "Fixture tool: Core dependency resolution",
  },
  {
    from: "scripts/ci/web-affected-tests.mjs",
    expression: 'import(\n    requireWeb.resolve("vitest/node")\n  )',
    reason: "CI: resolve the fixed Vitest runner from Web's peer set",
  },
];

export function inventoryCandidateImports(
  root: string,
  files?: string[],
  reviewed = COMPUTED_SITES,
) {
  const tracked =
    files ??
    execFileSync("git", ["ls-files", "-z", ...CANDIDATE_INVENTORY_ROOTS], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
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
  const configs = new Map<
    string,
    { options: ts.CompilerOptions; cache: ts.ModuleResolutionCache }
  >();
  const configOf = new Map<string, string | undefined>();
  const edges: { from: string; specifier: string; to: string }[] = [];
  const unresolved: { from: string; specifier: string }[] = [];
  const computed: { from: string; expression: string }[] = [];
  const visited = new Set<string>();
  const forbidden: string[] = [];
  function options(filename: string) {
    const dir = path.dirname(filename);
    if (!configOf.has(dir))
      configOf.set(dir, ts.findConfigFile(dir, ts.sys.fileExists));
    const config = configOf.get(dir);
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
        configs.set(key, withCache(parsed.options));
      } else
        configs.set(
          key,
          withCache({
            module: ts.ModuleKind.NodeNext,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
            allowJs: true,
          }),
        );
    }
    return configs.get(key)!;
  }
  // One resolution cache per effective config; the cache keys entries by resolution mode.
  function withCache(options: ts.CompilerOptions) {
    return {
      options,
      cache: ts.createModuleResolutionCache(
        root,
        (name: string) => name,
        options,
      ),
    };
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
    const { options: opts, cache } = options(filename);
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
        cache,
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
  const available = [...reviewed];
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
      // Each reviewed occurrence approves one discovered occurrence, never two.
      const index = available.findIndex(
        (entry) =>
          entry.from === site.from && entry.expression === site.expression,
      );
      const [match] = index < 0 ? [] : available.splice(index, 1);
      return { ...site, classification: match?.reason ?? null };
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
      `Unclassified computed imports (review each, then add its exact path and expression to COMPUTED_SITES): ${unclassified
        .map((site) => `\n${site.from}: ${site.expression}`)
        .join("")}`,
    );
  if (relevant.length)
    throw new Error(`Unresolved candidate edges: ${JSON.stringify(relevant)}`);
}
