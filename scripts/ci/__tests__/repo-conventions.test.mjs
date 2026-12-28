import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "vitest";

// Conventions that used to live only as prose in docs/agents and .cursor/rules.
// Each case names the rule it replaces.
// CI runs this file in the required Biome job (and Test CLI) with
// EFFECT_BASELINE_BASE_REF set, so convention-baseline.json can only shrink (the *Exceptions keys aside).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const BASELINE_FILE = "scripts/ci/convention-baseline.json";

function tracked(...pathspecs) {
  return execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

// A tracked file deleted in the working tree reads as null.
function read(file) {
  try {
    return readFileSync(join(ROOT, file), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// JSON with comments and trailing commas, as Biome accepts in its configs.
function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const end = text.indexOf('"', i + 1);
      let close = end;
      while (text[close - 1] === "\\") close = text.indexOf('"', close + 1);
      out += text.slice(i, close + 1);
      i = close;
    } else if (char === "/" && text[i + 1] === "/") {
      i = text.indexOf("\n", i) - 1;
      if (i < 0) break;
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i) + 1;
    } else {
      out += char;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const readJson = (file) => parseJsonc(read(file));

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function dependencies(manifest) {
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {}),
  );
}

const WORKSPACE_MANIFESTS = tracked(
  "apps/*/package.json",
  "packages/*/package.json",
).filter((file) => file.split("/").length === 3);
const WORKSPACE_NAMES = new Set(
  WORKSPACE_MANIFESTS.map((file) => readJson(file).name),
);

// semver.org's version grammar: exact versions only, prerelease and build allowed.
const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

function unpinnedDependencies(file, manifest) {
  return dependencies(manifest)
    .filter(([name, spec]) =>
      spec === "workspace:*"
        ? !WORKSPACE_NAMES.has(name)
        : !EXACT_VERSION.test(spec),
    )
    .map(([name, spec]) => `${file} ${name}@${spec}`);
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const NOT_SOURCE = /\/(?:generated|dist|node_modules)\//;
const FROM = String.raw`\s*from\s*["'](@sokosumi\/[\w-]+)`;
const DIRECT_REEXPORT = new RegExp(
  String.raw`export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})${FROM}`,
  "g",
);
const NAMED_IMPORT = new RegExp(
  String.raw`import\s+(?:type\s+)?([\w$]+\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?${FROM}`,
  "g",
);
const LOCAL_EXPORT =
  /export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)|export\s+default\s+([\w$]+)\s*(?:;|$)|export\s*=\s*([\w$]+)/gm;

// Tracked source files in each workspace, with the package that owns them.
const WORKSPACE_SOURCES = WORKSPACE_MANIFESTS.flatMap((manifest) => {
  const ownName = readJson(manifest).name;
  return tracked(dirname(manifest))
    .filter((file) => SOURCE_FILE.test(file) && !NOT_SOURCE.test(file))
    .map((file) => ({ file, ownName }));
});

const DB_SPECIFIER =
  /^(?:@sokosumi\/database|@prisma\/[^/]+|prisma|pg|pg-pool|postgres|@neondatabase\/[^/]+|@vercel\/postgres)(?:\/.*)?$|(?:^|\/)packages\/database(?:\/|$)/;

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// `{ a, type b, c as d }` -> local names a, b, d (or source names for exports).
function bindings(list, side) {
  return (list ?? "")
    .split(",")
    .map((part) => part.trim().replace(/^type\s+/, ""))
    .filter(Boolean)
    .map((part) => {
      const [name, alias] = part.split(/\s+as\s+/);
      return side === "local" ? (alias ?? name) : name;
    });
}

function crossPackageReexports(file, text, ownName) {
  const found = [];
  const foreign = new Map();
  for (const match of text.matchAll(DIRECT_REEXPORT)) {
    if (match[1] !== ownName) {
      found.push(`${file}:${lineOf(text, match.index)} re-exports ${match[1]}`);
    }
  }
  for (const match of text.matchAll(NAMED_IMPORT)) {
    const [, defaultName, named, namespace, source] = match;
    if (source === ownName) continue;
    const names = [
      defaultName?.replace(/[\s,]/g, ""),
      namespace,
      ...bindings(named, "local"),
    ].filter(Boolean);
    for (const name of names) foreign.set(name, source);
  }
  for (const match of text.matchAll(LOCAL_EXPORT)) {
    const names = [...bindings(match[1], "source"), match[2], match[3]];
    for (const name of names.filter(Boolean)) {
      if (foreign.has(name)) {
        found.push(
          `${file}:${lineOf(text, match.index)} re-exports ${foreign.get(name)} (${name})`,
        );
      }
    }
  }
  return found;
}

// Biome reads every category up to `:` (a `(value)` suffix narrows it), so
// parse them all. Selectors that would silence a guarded rule.
const DIRECTIVE =
  /biome-ignore(-all|-start|-end)?[ \t]+((?:[^:\n(]|\([^)\n]*\))*)/g;
const GUARDED = {
  "lint/plugin/no-double-cast": ["lint", "lint/plugin"],
  "lint/style/noEnum": ["lint", "lint/style"],
};
// Web's database boundary takes no exemption at all.
const WEB_DB_RULE = "lint/style/noRestrictedImports";

// Returns the site exemptions for the guarded rules (rule -> file -> the
// trimmed line each one silences) and every directive that could silence a
// guarded rule some other way: file- or range-wide, group-wide, with other
// categories, with a value, or on the Web database boundary.
function exemptions(files) {
  const sites = Object.fromEntries(
    Object.keys(GUARDED).map((rule) => [rule, {}]),
  );
  const rejected = [];
  const locations = [];
  for (const file of files) {
    const text = read(file);
    if (text === null) continue;
    const lines = text.split("\n");
    for (const match of text.matchAll(DIRECTIVE)) {
      const [, kind, header] = match;
      const selectors = header.trim().split(/\s+/).filter(Boolean);
      const bare = selectors.map((selector) => selector.replace(/\(.*$/, ""));
      const rules = Object.entries(GUARDED)
        .filter(([rule, groups]) =>
          bare.some((name) => name === rule || groups.includes(name)),
        )
        .map(([rule]) => rule);
      const webDb =
        file.startsWith("apps/web/") &&
        bare.some((name) => ["lint", "lint/style", WEB_DB_RULE].includes(name));
      if (!rules.length && !webDb) continue;
      const line = lineOf(text, match.index);
      if (
        webDb ||
        kind ||
        selectors.length !== 1 ||
        selectors[0] !== rules[0] ||
        rules.length !== 1
      ) {
        rejected.push(
          `${file}:${line} biome-ignore${kind ?? ""} ${header.trim()}`,
        );
        continue;
      }
      const silenced = (lines[line] ?? "").trim();
      (sites[rules[0]][file] ??= []).push(silenced);
      locations.push({ rule: rules[0], file, line: line + 1 });
    }
  }
  for (const byFile of Object.values(sites)) {
    for (const list of Object.values(byFile)) list.sort();
  }
  return { sites, rejected, locations };
}

// Reads the baseline at `ref`. Null only when `ref` is a commit that predates
// the baseline file; an unknown ref or an unreadable file throws.
function baselineAt(ref) {
  const git = (args) =>
    execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
  try {
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(
      `EFFECT_BASELINE_BASE_REF "${ref}" is not a commit here; fetch it.`,
    );
  }
  try {
    git(["cat-file", "-e", `${ref}:${BASELINE_FILE}`]);
  } catch {
    return null;
  }
  return JSON.parse(git(["show", `${ref}:${BASELINE_FILE}`]));
}

// Entries in `head` that `base` does not have, counted as a multiset.
function added(head, base) {
  const left = [...(base ?? [])];
  return head.filter((entry) => {
    const index = left.indexOf(entry);
    if (index === -1) return true;
    left.splice(index, 1);
    return false;
  });
}

const BIOME = join(ROOT, "node_modules/@biomejs/biome/bin/biome");

// Lints copies of `files` with every biome-ignore disabled (line numbers
// kept), so Biome reports what the directives would hide. Biome parses the
// source, so comments and quoting cannot move a finding.
function lintUnsuppressed(files, rules, plugin) {
  const dir = mkdtempSync(join(tmpdir(), "repo-conventions-"));
  try {
    copyFileSync(join(ROOT, "biome-plugins", plugin), join(dir, plugin));
    writeFileSync(
      join(dir, "biome.json"),
      JSON.stringify({
        plugins: [`./${plugin}`],
        files: { maxSize: 256 * 1024 * 1024 },
        linter: { rules: { preset: "none", ...rules } },
      }),
    );
    let copied = 0;
    for (const file of files) {
      const text = read(file);
      if (text === null) continue;
      copied += 1;
      mkdirSync(join(dir, dirname(file)), { recursive: true });
      writeFileSync(
        join(dir, file),
        text.replaceAll("biome-ignore", "biome-unused"),
      );
    }
    const run = spawnSync(
      process.execPath,
      [
        BIOME,
        "lint",
        "--reporter=json",
        "--max-diagnostics=none",
        "--vcs-enabled=false",
        ...new Set(files.map((file) => file.split("/")[0])),
      ],
      { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    assert.ok(run.stdout, run.stderr);
    const report = JSON.parse(run.stdout);
    // A file Biome skips (size, unknown type) would pass silently.
    assert.equal(
      report.summary.changed + report.summary.unchanged,
      copied,
      "Biome skipped a file in the convention lint.",
    );
    return report.diagnostics.map((diagnostic) => ({
      category: diagnostic.category,
      file: diagnostic.location?.path,
      line: diagnostic.location?.start?.line,
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RULE_CATEGORY = {
  "lint/plugin/no-double-cast": "plugin",
  "lint/style/noEnum": "lint/style/noEnum",
};

// An Ably publish in a Core route handler runs after the response
// (SOKOSUMI-CORE-60). A call to an imported publisher (aliases resolved) is
// fine only as an argument of `afterResponse(` or `waitUntil(` (through any
// `runAsBackgroundWork(`, which only sets log context and returns the promise),
// or under an `awaited-publish: <reason>` comment on its statement or an
// enclosing one.
const PUBLISHER =
  /^publish(?:Chat|Task|Job|Notification|Cleared|Calendar|Channel|Organization|Mention)/;
const DETACHERS = new Set(["afterResponse", "waitUntil"]);
// typescript 7 has no JS API; core pins the 6.x build for tools like this.
const ts = createRequire(join(ROOT, "apps/core/package.json"))(
  "@typescript/typescript6",
);

function awaitedPublishes(text) {
  const source = ts.createSourceFile(
    "route.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  // Local names that publish: named and aliased imports, destructured dynamic
  // imports, and namespaces reached as `ns.publishX(`. Imported detachers too.
  const publishers = new Set();
  const namespaces = new Set();
  const detachers = new Set(DETACHERS);
  const isImportCall = (node) => {
    const call = ts.isAwaitExpression(node) ? node.expression : node;
    return (
      ts.isCallExpression(call) &&
      call.expression.kind === ts.SyntaxKind.ImportKeyword
    );
  };
  const collect = (node) => {
    const bindings = ts.isImportDeclaration(node)
      ? node.importClause?.namedBindings
      : undefined;
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (PUBLISHER.test(imported)) publishers.add(element.name.text);
        if (DETACHERS.has(imported)) detachers.add(element.name.text);
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      isImportCall(node.initializer)
    ) {
      if (ts.isIdentifier(node.name)) namespaces.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (PUBLISHER.test(imported)) publishers.add(element.name.text);
        }
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  const isPublishCall = (node) =>
    ts.isCallExpression(node) &&
    ((ts.isIdentifier(node.expression) &&
      publishers.has(node.expression.text)) ||
      (ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        namespaces.has(node.expression.expression.text) &&
        PUBLISHER.test(node.expression.name.text)));
  const marked = (statement) =>
    (ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []).some(
      (range) => text.slice(range.pos, range.end).includes("awaited-publish:"),
    );
  const found = [];
  const visit = (node) => {
    if (isPublishCall(node)) {
      let detached = false;
      let allowed = false;
      for (let child = node, up = node.parent; up; child = up, up = up.parent) {
        if (
          ts.isCallExpression(up) &&
          up.arguments.includes(child) &&
          ts.isIdentifier(up.expression) &&
          detachers.has(up.expression.text)
        ) {
          detached = true;
          break;
        }
        if (ts.isStatement(up) && marked(up)) allowed = true;
      }
      if (!detached && !allowed) {
        found.push(
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Lines calling `<anything>.body(null, 204)`, which empty(c) from
// @/helpers/response replaces. Only that literal form: not `new Response(null,
// { status: 204 })`, a `{ status: 204 }` second argument, or a status held in a
// variable.
function raw204BodyCalls(text) {
  const source = ts.createSourceFile(
    "route.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "body" &&
      node.arguments[0]?.kind === ts.SyntaxKind.NullKeyword &&
      node.arguments[1]?.getText() === "204"
    ) {
      found.push(
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Prisma 8 rejects two writes in flight on one transaction. Only a write spelled
// inside the Promise call on a client named like a transaction is seen; one
// inside a helper that receives the client is left to review.
const PARALLEL = /^Promise\.(?:all|allSettled|any|race)$/;
const TRANSACTION_CLIENT = /^(?:tx|trx|transaction)$|Tx$/;
const MODEL_WRITE =
  /^(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)$/;

function parallelTransactionWrites(text) {
  const source = ts.createSourceFile(
    "query.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const isClient = (node) =>
    ts.isIdentifier(node) && TRANSACTION_CLIENT.test(node.text);
  const isWrite = (node) => {
    if (ts.isTaggedTemplateExpression(node)) {
      const { tag } = node;
      return (
        ts.isPropertyAccessExpression(tag) &&
        tag.name.text === "$executeRaw" &&
        isClient(tag.expression)
      );
    }
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (callee.name.text === "$executeRaw") return isClient(callee.expression);
    return (
      MODEL_WRITE.test(callee.name.text) &&
      ts.isPropertyAccessExpression(callee.expression) &&
      isClient(callee.expression.expression)
    );
  };
  // A callback that takes its own client is its own transaction.
  const takesClient = (node) =>
    ts.isFunctionLike(node) &&
    node.parameters.some((parameter) => isClient(parameter.name));
  const writes = (node) =>
    !takesClient(node) && (isWrite(node) || !!ts.forEachChild(node, writes));
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      PARALLEL.test(node.expression.getText()) &&
      node.arguments.some(writes)
    ) {
      found.push(
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Forms Prisma 8 drops (docs/agents/core-data-access.md#prisma-8). Matched by
// syntax, so a filter built under a computed key is left to review.
const PRISMA_SOURCE =
  /^(?:(?:apps\/core|packages\/database)\/(?:src|scripts)|scripts)\//;
const TEST_SOURCE =
  /\.(?:test|fixture)\.[cm]?[jt]sx?$|\/(?:__tests__|__fixtures__|test|test-fixtures)\//;
// Not `isEmpty`: it is an ordinary flag name, so syntax cannot tell it apart.
const LIST_FILTERS = new Set(["has", "hasSome", "hasEvery"]);
const JSON_ONLY_FILTER =
  /^(?:string|array)_(?:contains|starts_with|ends_with)$/;
// The keys of `relation: { ... }` in a write; elsewhere `set` and `upsert` are
// ordinary names.
const RELATION_WRITES = new Set(
  "connect connectOrCreate create createMany delete deleteMany disconnect set update updateMany upsert".split(
    " ",
  ),
);
const COUNTER_WRITES = new Set([
  "increment",
  "decrement",
  "multiply",
  "divide",
]);
const PATH_SIBLINGS = new Set(["equals", "not", "lt", "lte", "gt", "gte"]);

// The initializer of the closest declaration of a name. A parameter or a
// destructured name hides an outer one and has no value to follow.
function localValue(identifier) {
  const name = identifier.text;
  const binds = (node) =>
    ts.isIdentifier(node)
      ? node.text === name
      : node.elements.some((element) => element.name && binds(element.name));
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (
      ts.isFunctionLike(scope) &&
      scope.parameters.some((parameter) => binds(parameter.name))
    ) {
      return undefined;
    }
    for (const statement of scope.statements ?? []) {
      if (!ts.isVariableStatement(statement)) continue;
      const declaration = statement.declarationList.declarations.find((item) =>
        binds(item.name),
      );
      if (declaration) {
        return ts.isIdentifier(declaration.name)
          ? declaration.initializer
          : undefined;
      }
    }
  }
  return undefined;
}

// The object literals a value can be: behind a local name, a condition, a cast
// or a call's arguments (`Object.assign({}, data)`). A value from a parameter,
// a helper's result or a later assignment is left to review.
function objectLiterals(node, seen = new Set()) {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  if (ts.isObjectLiteralExpression(node)) return [node];
  let parts = [];
  if (ts.isIdentifier(node)) parts = [localValue(node)];
  else if (ts.isConditionalExpression(node)) {
    parts = [node.whenTrue, node.whenFalse];
  } else if (ts.isBinaryExpression(node)) parts = [node.left, node.right];
  else if (ts.isCallExpression(node)) parts = node.arguments;
  else if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    parts = [node.expression];
  }
  return parts.flatMap((part) => objectLiterals(part, seen));
}

// `[key, value]` of an object literal, with its spreads opened.
function objectEntries(literal, seen = new Set()) {
  if (seen.has(literal)) return [];
  seen.add(literal);
  return literal.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property)) {
      return objectLiterals(property.expression).flatMap((spread) =>
        objectEntries(spread, seen),
      );
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      return [[property.name.text, property.name]];
    }
    return ts.isPropertyAssignment(property)
      ? [[property.name.text, property.initializer]]
      : [];
  });
}

// `update: { calls: { increment: 1 } }` of an upsert, however it is composed.
function isCounterUpsert(call) {
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== "upsert"
  ) {
    return false;
  }
  const seen = new Set();
  const counts = (value) =>
    objectLiterals(value).some((literal) => {
      if (seen.has(literal)) return false;
      seen.add(literal);
      return objectEntries(literal).some(
        ([key, nested]) => COUNTER_WRITES.has(key) || counts(nested),
      );
    });
  return objectLiterals(call.arguments[0])
    .flatMap((input) => objectEntries(input))
    .some(([key, value]) => key === "update" && counts(value));
}

function prisma8Forms(text) {
  const source = ts.createSourceFile(
    "query.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && isCounterUpsert(node)) {
      found.push("counterUpsert");
    }
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (name === "$extends" || name === "$use") found.push(name);
      else if (name === "$queryRawTyped") found.push("typedSql");
      else if (/^\$(?:queryRaw|executeRaw)Unsafe$/.test(name)) {
        found.push("rawUnsafe");
      } else if (
        name === "skip" &&
        /^Prisma(?:Raw)?$/.test(node.expression.getText())
      ) {
        found.push("Prisma.skip");
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const keys = [];
      // A method or function member makes a Map-like object, not a query.
      let hasMethod = false;
      for (const property of node.properties) {
        const name = property.name?.text;
        if (name === undefined) continue;
        if (
          ts.isShorthandPropertyAssignment(property) ||
          (ts.isPropertyAssignment(property) &&
            !ts.isFunctionLike(property.initializer))
        ) {
          keys.push(name);
          if (name === "relationLoadStrategy" || name === "omit") {
            found.push(name);
          }
        } else hasMethod = true;
      }
      // `field: { ... }`, also behind a condition.
      let value = node;
      while (
        ts.isConditionalExpression(value.parent) ||
        ts.isParenthesizedExpression(value.parent)
      ) {
        value = value.parent;
      }
      const isFieldValue =
        !hasMethod && ts.isPropertyAssignment(value.parent) && keys.length > 0;
      if (isFieldValue && keys.every((key) => LIST_FILTERS.has(key))) {
        found.push(...keys.map(() => "listFilter"));
      }
      if (isFieldValue && keys.every((key) => RELATION_WRITES.has(key))) {
        for (const key of keys) {
          if (key === "upsert" || key === "set") {
            found.push("nestedUpsertOrSet");
          }
        }
      }
      if (
        keys.some((key) => JSON_ONLY_FILTER.test(key)) ||
        (keys.includes("path") && keys.some((key) => PATH_SIBLINGS.has(key)))
      ) {
        found.push("jsonFilter");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// `view` blocks and implicit many-to-many relations (two list fields pointing
// at each other under one relation name) in the Prisma schema.
function prisma8SchemaForms(schemas) {
  const found = [];
  const lists = [];
  for (const { file, text } of schemas) {
    const clean = text.replace(/\/\/.*$/gm, "");
    for (const [, kind, model, body] of clean.matchAll(
      /^(model|view)\s+(\w+)\s*\{([\s\S]*?)^\}/gm,
    )) {
      if (kind === "view") found.push({ file, form: "view" });
      for (const [, type, rest] of body.matchAll(
        /^\s*\w+\s+(\w+)\[\](.*)$/gm,
      )) {
        const relation = rest.match(/@relation\(\s*(?:name:\s*)?"(\w+)"/)?.[1];
        lists.push({ file, model, type, relation });
      }
    }
  }
  const paired = new Set();
  for (const [index, left] of lists.entries()) {
    if (paired.has(left)) continue;
    const right = lists
      .slice(index + 1)
      .find(
        (other) =>
          !paired.has(other) &&
          other.model === left.type &&
          other.type === left.model &&
          other.relation === left.relation,
      );
    if (!right) continue;
    paired.add(right);
    found.push({ file: left.file, form: "implicitManyToMany" });
  }
  return found;
}

// Prisma queries written in place: `<client>.<model>.<method>` and raw SQL, for
// any client name. Matched by syntax, so a destructured or bracket-read model
// delegate is left to review.
const QUERY_METHODS = new Set(
  "aggregate count create createMany createManyAndReturn delete deleteMany findFirst findFirstOrThrow findMany findUnique findUniqueOrThrow groupBy update updateMany updateManyAndReturn upsert".split(
    " ",
  ),
);
const RAW_QUERY = /^\$(?:queryRaw|executeRaw)(?:Unsafe|Typed)?$/;

function directQueries(text, models) {
  const source = ts.createSourceFile(
    "route.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  let count = 0;
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (
        RAW_QUERY.test(name) ||
        (QUERY_METHODS.has(name) &&
          ts.isPropertyAccessExpression(node.expression) &&
          models.has(node.expression.name.text))
      ) {
        count += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

// The shrink-only baseline plus its exceptions, each of which states a reason.
function withExceptions(baseline, exceptions, label) {
  const allowed = { ...baseline };
  for (const [file, exception] of Object.entries(exceptions)) {
    assert.ok(
      exception.reason?.trim(),
      `${BASELINE_FILE}: ${label} ${file} needs a reason.`,
    );
    allowed[file] = (allowed[file] ?? 0) + exception.count;
  }
  return allowed;
}

describe("repo conventions", () => {
  test("registry dependencies are pinned to an exact version", () => {
    const manifests = tracked("package.json", "*/package.json");
    assert.ok(manifests.length > 10, "no package.json files found");
    assert.deepEqual(
      manifests.flatMap((file) => unpinnedDependencies(file, readJson(file))),
      [],
      'Pin the version pnpm-lock.yaml resolves ("1.2.3", not "^1.2.3") and run `pnpm install`; "workspace:*" is only for workspace packages.',
    );
  });

  test("no package re-exports another @sokosumi package", () => {
    assert.ok(WORKSPACE_SOURCES.length > 1000, "workspace sources not found");
    const counts = {};
    for (const { file, ownName } of WORKSPACE_SOURCES) {
      const text = read(file);
      if (text === null) continue;
      const found = crossPackageReexports(file, text, ownName);
      if (found.length) counts[file] = found;
    }
    const { reexports } = JSON.parse(read(BASELINE_FILE));
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(counts).map(([file, found]) => [file, found.length]),
      ),
      reexports,
      `Import the symbol from the package that owns it at each call site (.cursor/rules/avoid-re-exports.mdc). Found:\n${Object.values(counts).flat().join("\n")}\nWhen you remove one, lower its count in ${BASELINE_FILE}.`,
    );
  });

  test("Web reaches data only through Core", () => {
    const hint =
      "Web uses the generated Core client; add a Core endpoint instead (docs/agents/architecture.md#database-access).";
    assert.deepEqual(
      dependencies(readJson("apps/web/package.json"))
        .map(([name]) => name)
        .filter((name) => DB_SPECIFIER.test(name)),
      [],
      hint,
    );
    // Every tracked Web source file, including the Biome-excluded `src/components/ui`,
    // suppressions disabled. pnpm-workspace.yaml public-hoists @prisma/client
    // and pg, so an import resolves without a manifest entry.
    // Tracked files only: generated/ and dist/ count here too.
    const imports = lintUnsuppressed(
      tracked("apps/web").filter((file) => SOURCE_FILE.test(file)),
      {},
      "web-db-imports.grit",
    ).map(({ category, file, line }) => `${file}:${line} ${category}`);
    assert.deepEqual(imports, [], hint);
    // apps/web/biome.json gives the same answer in the editor.
    const groups = readJson("apps/web/biome.json")
      .overrides.filter(
        (override) =>
          override.includes?.includes("**") &&
          override.linter?.rules?.style?.noRestrictedImports?.level === "error",
      )
      .flatMap(
        (override) =>
          override.linter.rules.style.noRestrictedImports.options?.patterns ??
          [],
      )
      .flatMap((pattern) => pattern.group);
    for (const name of [
      "@sokosumi/database/**",
      "**/packages/database/**",
      "@prisma/**",
      "pg/**",
      "pg-pool/**",
    ]) {
      assert.ok(
        groups.includes(name),
        `apps/web/biome.json no longer bans ${name} at error level`,
      );
    }
    assert.deepEqual(
      tracked("apps/web").filter((file) => file.includes("/__mocks__/")),
      [],
      "Web colocates vi.mock next to the test; it has no __mocks__ directory.",
    );
  });

  test("Biome is configured once at the root", () => {
    const root = readJson("biome.jsonc");
    assert.ok(
      root.root !== false && root.extends === undefined,
      "biome.jsonc is the root config.",
    );
    assert.equal(root.linter.rules.style?.noEnum, "error");
    const rootManifest = readJson("package.json");
    assert.ok(
      rootManifest.devDependencies?.["@biomejs/biome"],
      "@biomejs/biome is a root devDependency.",
    );
    const excluded = root.files.includes
      .filter((glob) => /^!(?:apps|packages)\/[\w-]+\/\*\*$/.test(glob))
      .map((glob) => glob.slice(1, -3));
    const configs = tracked("*biome.json", "*biome.jsonc").filter(
      (file) => file !== "biome.jsonc",
    );
    const wrong = configs.filter((file) => {
      if (excluded.some((dir) => file.startsWith(dir))) return true;
      const config = readJson(file);
      return (
        config.extends !== "//" ||
        config.root !== false ||
        JSON.stringify(config).includes("noEnum")
      );
    });
    for (const manifest of WORKSPACE_MANIFESTS) {
      const dir = dirname(manifest);
      if (excluded.includes(dir)) continue;
      if (
        !["json", "jsonc"].some((ext) =>
          configs.includes(`${dir}/biome.${ext}`),
        )
      ) {
        wrong.push(`${dir} has no biome.json`);
      }
    }
    for (const manifest of tracked("*package.json")) {
      if (manifest === "package.json") continue;
      const fields = [...DEPENDENCY_FIELDS].filter(
        (field) => readJson(manifest)[field]?.["@biomejs/biome"],
      );
      if (fields.length) wrong.push(`${manifest} depends on @biomejs/biome`);
    }
    for (const field of DEPENDENCY_FIELDS) {
      if (
        field !== "devDependencies" &&
        rootManifest[field]?.["@biomejs/biome"]
      ) {
        wrong.push(`package.json lists @biomejs/biome in ${field}`);
      }
    }
    assert.deepEqual(
      wrong,
      [],
      'Every Biome-covered workspace has a biome.json with "root": false and "extends": "//" and no noEnum switch; excluded workspaces have none; @biomejs/biome is a root devDependency only.',
    );
  });

  test("Core routes do not await an Ably publish in front of the response", () => {
    const flagged = (...lines) =>
      awaitedPublishes(
        [
          'import { publishChatRoomsChanged, publishTaskEventData as emit, publishClearedNotifications } from "x";',
          ...lines,
        ].join("\n"),
      ).map((line) => line - 1);
    assert.deepEqual(
      flagged("await publishChatRoomsChanged({});"),
      [1],
      "plain await",
    );
    assert.deepEqual(
      flagged("afterResponse(() => publishChatRoomsChanged({}));"),
      [],
      "afterResponse",
    );
    assert.deepEqual(
      flagged(
        "waitUntil(runAsBackgroundWork(async () => {",
        '  const label = ")";',
        "  await publishChatRoomsChanged({ label });",
        "}));",
      ),
      [],
      "waitUntil through runAsBackgroundWork, with a paren inside a string",
    );
    assert.deepEqual(
      flagged("await runAsBackgroundWork(() => publishChatRoomsChanged({}));"),
      [1],
      "runAsBackgroundWork alone still blocks the response",
    );
    assert.deepEqual(flagged("await emit({});"), [1], "aliased publisher");
    assert.deepEqual(
      flagged("await publishClearedNotifications({});"),
      [1],
      "publishClearedNotifications",
    );
    assert.deepEqual(
      flagged(
        'import * as realtime from "@/lib/ably/publish";',
        "await realtime.publishChatRoomsChanged({});",
      ),
      [2],
      "namespace import",
    );
    assert.deepEqual(
      flagged(
        'const { publishChatRoomsChanged: push } = await import("@/lib/ably/publish");',
        "await push({});",
      ),
      [2],
      "dynamic import destructuring, aliased",
    );
    assert.deepEqual(
      flagged(
        'import { afterResponse as background } from "@/helpers/after-response";',
        "background(() => publishChatRoomsChanged({}));",
      ),
      [],
      "an imported detacher alias detaches",
    );
    assert.deepEqual(
      flagged(
        "// awaited-publish: ordered",
        "const [r] = await Promise.allSettled([publishChatRoomsChanged({})]);",
        "",
        "await publishChatRoomsChanged({});",
      ),
      [4],
      "a marker covers its statement only",
    );
    const routes = tracked("apps/core/src/routes/**/*.ts").filter(
      // channel-membership.ts is the helper the handlers call, not a handler.
      (file) => !/\.test\.ts$|\/channel-membership\.ts$/.test(file),
    );
    assert.ok(routes.length > 100, "core routes not found");
    const offenders = routes.flatMap((file) => {
      const text = read(file);
      return text === null
        ? []
        : awaitedPublishes(text).map((line) => `${file}:${line}`);
    });
    assert.deepEqual(
      offenders,
      [],
      "Run the publish after the response: afterResponse(() => publish...(...)) from @/helpers/after-response. If clients need it in request order (a full message event, a revocation), keep it awaited under an `// awaited-publish: <reason>` comment. See docs/agents/background-work.md.",
    );
  });

  test("Core routes do not call .body(null, 204)", () => {
    const flagged = (...lines) => raw204BodyCalls(lines.join("\n"));
    assert.deepEqual(flagged("return c.body(null, 204);"), [1]);
    assert.deepEqual(
      flagged("return c.body(", "  null, // no content", "  204,", ");"),
      [1],
      "a call split by a comment",
    );
    assert.deepEqual(
      flagged("return context.body(/* empty */ null, 204);"),
      [1],
      "any receiver",
    );
    assert.deepEqual(
      flagged(
        "// return c.body(null, 204);",
        "/* c.body(null, 204) */",
        'const hint = "c.body(null, 204)";',
        "const code = `c.body(null, 204)`;",
      ),
      [],
      "comments and strings",
    );
    assert.deepEqual(
      flagged(
        "c.body(null, 200);",
        'c.body("", 204);',
        "empty(c);",
        "new Response(null, { status: 204 });",
      ),
      [],
      "other responses",
    );
    const offenders = tracked("apps/core/src/routes/*.ts")
      .filter((file) => !file.endsWith(".test.ts"))
      .flatMap((file) =>
        raw204BodyCalls(read(file) ?? "").map((line) => `${file}:${line}`),
      );
    assert.deepEqual(offenders, [], "Return empty(c) from @/helpers/response.");
  });

  test("no new use of what Prisma 8 drops", () => {
    assert.deepEqual(
      prisma8Forms(`
        db.$extends({}); db.$use(fn); db.$queryRawTyped(q);
        db.$queryRawUnsafe(q); db.$executeRawUnsafe(q);
        find({ relationLoadStrategy: "join", omit: { a: true }, x: Prisma.skip });
        update({ data: { a: { upsert: {} }, b: { set: [] } } });
        find({ where: { tags: { has: "a" }, more: { hasSome: ids } } });
        find({ where: { meta: { path: ["a"], equals: 1 } } });
        find({ where: { meta: { array_contains: [1] } } });
      `).sort(),
      [
        "$extends",
        "$use",
        "Prisma.skip",
        "jsonFilter",
        "jsonFilter",
        "listFilter",
        "listFilter",
        "nestedUpsertOrSet",
        "nestedUpsertOrSet",
        "omit",
        "rawUnsafe",
        "rawUnsafe",
        "relationLoadStrategy",
        "typedSql",
      ],
    );
    assert.deepEqual(
      prisma8Forms(`
        const cache = { has: (key) => true, set(key) {} };
        route({ path: "/a" }); cache.set("a", 1); new URLSearchParams().has("a");
        type Filter = { array_contains?: unknown[] };
        save({ name, upsert: true }); grade({ row: { id, set: "lab" } });
      `),
      [],
    );
    assert.deepEqual(
      prisma8Forms(`
        find({ omit }); find({ where: { tags: { has } } });
        find({ where: { tags: ids ? { hasSome } : undefined } });
        find({ x: PrismaRaw.skip });
      `).sort(),
      ["Prisma.skip", "listFilter", "listFilter", "omit"],
    );
    assert.deepEqual(
      prisma8Forms(`
        view({ items, isEmpty: items.length === 0 });
        view({ state: { isEmpty: true } });
        make({ store: { set(key) {} }, other: { set: () => 1, has: (k) => k } });
      `),
      [],
    );
    assert.deepEqual(
      prisma8Forms(`
        tx.day.upsert({ where, create, update: { calls: { increment: 1 } } });
        tx.day.upsert({ where, create, update: { ...(a ? { n: { decrement: 1 } } : {}) } });
        tx.day.upsert({ where, create, update: {} });
        tx.day.upsert({ where, create, update: { name, calls: 1 } });
        tx.day.upsert({ where, create: { increment: 1 }, update });
        tx.day.update({ where, data: { calls: { increment: 1 } } });
      `),
      ["counterUpsert", "counterUpsert"],
    );
    // One write each: a local variable, a spread, a shorthand, and mixtures.
    for (const [counted, query] of [
      [
        1,
        "const data = { n: { increment: 1 } }; tx.day.upsert({ where, create, update: data });",
      ],
      [
        1,
        "const data = { n: { increment: 1 } }; tx.day.upsert({ where, create, update: { name, ...data } });",
      ],
      [
        1,
        "const update = { n: { increment: 1 } }; tx.day.upsert({ where, create, update });",
      ],
      [
        1,
        "const n = { increment: 1 }; tx.day.upsert({ where, create, update: { n } });",
      ],
      [
        1,
        "const increment = 1; tx.day.upsert({ where, create, update: { n: { increment } } });",
      ],
      [
        1,
        "const write = { update: { n: { increment: 1 } } }; tx.day.upsert({ where, create, ...write });",
      ],
      [
        1,
        "const input = { where, create, update: { n: { increment: 1 } } }; tx.day.upsert(input);",
      ],
      [
        1,
        "const data = { n: { increment: 1 } }; for (;;) { try { tx.day.upsert({ where, create, update: data }); } catch {} }",
      ],
      [
        1,
        "const base = { n: { increment: 1 } }; const update = a ? { ...base } : {}; tx.day.upsert({ where, create, update });",
      ],
      [
        0,
        "const data = { n: 1 }; tx.day.upsert({ where, create: { n: { increment: 1 } }, update: { ...data } });",
      ],
      [
        0,
        "const data = { n: { increment: 1 } }; function save(data) { tx.day.upsert({ where, create, update: data }); }",
      ],
      [
        0,
        "const data = { n: { increment: 1 } }; { const data = {}; tx.day.upsert({ where, create, update: data }); }",
      ],
      [
        0,
        "const day = await tx.day.update({ where, data: { n: { increment: 1 } } }); tx.log.upsert({ where, create, update: { dayId: day.id, day } });",
      ],
      [
        0,
        "const update = { ...update }; tx.day.upsert({ where, create, update });",
      ],
    ]) {
      assert.deepEqual(
        prisma8Forms(query),
        Array.from({ length: counted }, () => "counterUpsert"),
        query,
      );
    }
    const schema = (text) =>
      prisma8SchemaForms([{ file: "a.prisma", text }]).map(({ form }) => form);
    assert.deepEqual(
      schema(
        'view V {\n  id String\n}\nmodel A {\n  bs B[] @relation("x")\n}\nmodel B {\n  as A[] @relation("x")\n}\n',
      ),
      ["view", "implicitManyToMany"],
    );
    assert.deepEqual(
      schema(
        "model A {\n  bs B[]\n  tags String[]\n}\nmodel B {\n  a A @relation(fields: [aId], references: [id])\n}\n",
      ),
      [],
      "one-to-many and scalar lists",
    );

    const sources = tracked("apps/core", "packages/database", "scripts").filter(
      (file) =>
        PRISMA_SOURCE.test(file) &&
        SOURCE_FILE.test(file) &&
        !NOT_SOURCE.test(file) &&
        !TEST_SOURCE.test(file),
    );
    const schemas = tracked("packages/database/prisma/*.prisma").map(
      (file) => ({
        file,
        text: read(file) ?? "",
      }),
    );
    assert.ok(sources.length > 1000 && schemas.length > 5, "sources not found");
    const counts = {};
    const count = (form, file) => {
      counts[form] ??= {};
      counts[form][file] = (counts[form][file] ?? 0) + 1;
    };
    for (const file of sources) {
      for (const form of prisma8Forms(read(file) ?? "")) count(form, file);
    }
    for (const { form, file } of prisma8SchemaForms(schemas)) count(form, file);

    // Allowed: the shrink-only baseline plus the exceptions, each with a reason.
    const { prisma8, prisma8Exceptions } = JSON.parse(read(BASELINE_FILE));
    const allowed = { ...prisma8 };
    for (const [form, byFile] of Object.entries(prisma8Exceptions)) {
      allowed[form] = withExceptions(
        allowed[form],
        byFile,
        `prisma8Exceptions ${form}`,
      );
    }
    assert.deepEqual(
      counts,
      allowed,
      `Prisma 8 drops this form; write the query without it (docs/agents/core-data-access.md#prisma-8). When you remove one, lower its count in ${BASELINE_FILE}. If nothing else works, add it to prisma8Exceptions with a count and a reason.`,
    );
  });

  test("no parallel writes on one transaction client", () => {
    assert.deepEqual(
      parallelTransactionWrites(
        [
          "await Promise.all(items.map((data) => tx.task.create({ data })));",
          "await Promise.allSettled([tx.task.count(), billingTx.task.deleteMany({})]);",
          "await Promise.all([tx.$executeRaw`DELETE FROM a`]);",
          "await Promise.all([tx.task.findMany(), tx.task.count()]);",
          "await Promise.all(items.map((data) => prisma.task.create({ data })));",
          "for (const data of items) await tx.task.create({ data });",
          "await Promise.all(items.map((data) => prisma.$transaction(async (tx) => tx.task.create({ data }))));",
          "await Promise.all(ids.map(() => prisma.$transaction(async (tx) => {",
          "  await Promise.all([tx.task.create({})]);",
          "})));",
        ].join("\n"),
      ),
      [1, 2, 3, 9],
    );
    const offenders = tracked("apps/core", "packages/database", "scripts")
      .filter(
        (file) =>
          PRISMA_SOURCE.test(file) &&
          SOURCE_FILE.test(file) &&
          !NOT_SOURCE.test(file) &&
          !TEST_SOURCE.test(file),
      )
      .flatMap((file) =>
        parallelTransactionWrites(read(file) ?? "").map(
          (line) => `${file}:${line}`,
        ),
      );
    assert.deepEqual(
      offenders,
      [],
      "Await writes on a transaction client one after another; Prisma 8 rejects parallel ones (docs/agents/core-data-access.md#prisma-8).",
    );
  });

  test("Core routes gain no direct database query", () => {
    const models = new Set(["task", "user"]);
    assert.equal(
      directQueries(
        `
          prisma.task.findMany(); tx.user.update({}); scope.networkDb.task.count();
          prisma.$queryRaw<Row[]>\`select 1\`; tx.$executeRaw(sql);
        `,
        models,
      ),
      5,
    );
    assert.equal(
      directQueries(
        `
          composio.connections.delete(id); cache.task.get(id); taskService.update(id);
          prisma.$transaction(run); // prisma.task.findMany()
        `,
        models,
      ),
      0,
    );

    // Prisma names a model's delegate with its first letter lowercased.
    const schemaModels = new Set(
      tracked("packages/database/prisma/*.prisma").flatMap((file) =>
        [...(read(file) ?? "").matchAll(/^(?:model|view)\s+(\w+)/gm)].map(
          ([, name]) => name[0].toLowerCase() + name.slice(1),
        ),
      ),
    );
    const routes = tracked("apps/core/src/routes").filter(
      (file) => SOURCE_FILE.test(file) && !TEST_SOURCE.test(file),
    );
    assert.ok(
      routes.length > 100 && schemaModels.size > 100,
      "routes or models not found",
    );
    const counts = {};
    for (const file of routes) {
      const count = directQueries(read(file) ?? "", schemaModels);
      if (count) counts[file] = count;
    }
    const { routeQueries, routeQueryExceptions } = JSON.parse(
      read(BASELINE_FILE),
    );
    assert.deepEqual(
      counts,
      withExceptions(
        routeQueries,
        routeQueryExceptions,
        "routeQueryExceptions",
      ),
      `Put a new query in a service module (apps/core/src/services/) and call it from the route (docs/agents/architecture.md#database-access). When you remove one from a route, lower its count in ${BASELINE_FILE}. A query that only moves between route files goes in routeQueryExceptions with a count and a reason.`,
    );
  });

  test("convention baselines only shrink", () => {
    const {
      reexports,
      prisma8,
      prisma8Exceptions,
      routeQueries,
      routeQueryExceptions,
      ...baseline
    } = JSON.parse(read(BASELINE_FILE));
    const { sites, rejected, locations } = exemptions(
      WORKSPACE_SOURCES.map(({ file }) => file),
    );
    assert.deepEqual(
      rejected,
      [],
      "Exempt a cast or an enum with one `biome-ignore <rule>: reason` line naming only that rule, and never Web's noRestrictedImports.",
    );
    assert.deepEqual(
      sites,
      baseline,
      `Fix the new \`as unknown as\` or enum instead of suppressing it. When you remove an exemption, delete its line from ${BASELINE_FILE}.`,
    );
    // Each exemption silences exactly one diagnostic of its rule.
    const found = lintUnsuppressed(
      [...new Set(locations.map(({ file }) => file))],
      { style: { noEnum: "error" } },
      "no-double-cast.grit",
    );
    const wrong = locations.flatMap(({ rule, file, line }) => {
      const count = found.filter(
        (diagnostic) =>
          diagnostic.file === file &&
          diagnostic.line === line &&
          diagnostic.category === RULE_CATEGORY[rule],
      ).length;
      return count === 1 ? [] : [`${file}:${line} ${rule} silences ${count}`];
    });
    assert.deepEqual(
      wrong,
      [],
      "Each exemption covers exactly one cast or enum.",
    );
    // The Biome job sets the base ref on PRs and merge groups and requires it.
    const baseRef = process.env.EFFECT_BASELINE_BASE_REF;
    if (process.env.CONVENTION_BASELINE_REQUIRE_BASE && !baseRef) {
      assert.fail("EFFECT_BASELINE_BASE_REF is required here.");
    }
    const previous = baseRef ? baselineAt(baseRef) : null;
    if (!previous) return;
    for (const [rule, byFile] of Object.entries(baseline)) {
      for (const [file, lines] of Object.entries(byFile)) {
        assert.deepEqual(
          added(lines, previous[rule]?.[file]),
          [],
          `${BASELINE_FILE}: new ${rule} exemption in ${file} against ${baseRef}. Exemptions may only go.`,
        );
      }
    }
    for (const [file, count] of Object.entries(reexports)) {
      assert.ok(
        count <= (previous.reexports?.[file] ?? 0),
        `${BASELINE_FILE}: re-exports in ${file} grew to ${count} against ${baseRef}. It may only shrink.`,
      );
    }
    // A rule's key is absent only on a base that predates the rule.
    if (previous.routeQueries) {
      for (const [file, count] of Object.entries(routeQueries)) {
        assert.ok(
          count <= (previous.routeQueries[file] ?? 0),
          `${BASELINE_FILE}: routeQueries in ${file} grew to ${count} against ${baseRef}. It may only shrink.`,
        );
      }
    }
    if (!previous.prisma8) return;
    for (const [form, byFile] of Object.entries(prisma8)) {
      for (const [file, count] of Object.entries(byFile)) {
        assert.ok(
          count <= (previous.prisma8[form]?.[file] ?? 0),
          `${BASELINE_FILE}: prisma8 ${form} in ${file} grew to ${count} against ${baseRef}. It may only shrink; a new use goes in prisma8Exceptions.`,
        );
      }
    }
  });
});
