import fs from "node:fs";
import path from "node:path";

/**
 * Static read of which message paths client components need, so a route's
 * client message bag can be checked against the components it renders.
 *
 * shortcut: regex over source, not a TypeScript AST (TypeScript 7 has no JS
 * API). It over-reports when unsure, so a gap shows as a failing test rather
 * than a raw key in the UI.
 */

const TRANSLATOR_METHODS = new Set(["rich", "markup", "raw", "has"]);

export interface FileMessagePaths {
  /** Message paths (namespace plus static key prefix) this file reads. */
  paths: string[];
  /** `useTranslations` arguments that are not a literal or known constant. */
  unresolved: string[];
}

export function blankComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`\\])\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

/** The dotted prefix a template literal fixes before its first `${`. */
function staticPrefix(template: string): string {
  const head = template.split("${")[0] ?? "";
  if (!template.includes("${")) {
    return head;
  }
  const lastDot = head.lastIndexOf(".");
  return lastDot === -1 ? "" : head.slice(0, lastDot);
}

/** A string or template literal argument, as the path it fixes; null if neither. */
function literalArgument(text: string): string | null {
  const match = /^\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`)/.exec(text);
  if (!match) {
    return null;
  }
  if (match[3] !== undefined) {
    return staticPrefix(match[3]);
  }
  return match[1] ?? match[2] ?? null;
}

/** Keys a translator call reads: one literal, or both arms of a ternary. */
function literalKeys(argument: string): string[] | null {
  const key = literalArgument(argument);
  if (key !== null) {
    return [key];
  }
  const ternary = /^[^"'`?(),]+\?\s*"([^"\n]*)"\s*:\s*"([^"\n]*)"\s*[,)]/.exec(
    argument,
  );
  return ternary ? [ternary[1] as string, ternary[2] as string] : null;
}

function resolveNamespace(
  argument: string,
  constants: ReadonlyMap<string, string>,
): string | null {
  const trimmed = argument.trim();
  if (trimmed === "") {
    return null;
  }
  const literal = literalArgument(trimmed);
  if (literal !== null) {
    return trimmed.startsWith("`${") ? null : literal;
  }
  return constants.get(trimmed) ?? null;
}

function isTemplateNamespace(argument: string): boolean {
  return argument.trim().startsWith("`") && argument.includes("${");
}

function join(namespace: string, key: string): string {
  return [namespace, key].filter(Boolean).join(".");
}

/** Whether `name` at `index` only sits in a hook dependency list or a type. */
function isInertUse(code: string, index: number, name: string): boolean {
  const before = code.slice(0, index).trimEnd();
  const after = code.slice(index + name.length).trimStart();
  if (before.endsWith("typeof")) {
    return true;
  }
  return (
    (before.endsWith("[") || before.endsWith(",")) &&
    (after.startsWith("]") || after.startsWith(","))
  );
}

/**
 * Message paths read through `useTranslations` in one source file. A key
 * passed as a literal narrows the path to that key; a translator that leaves
 * the file (a prop, an argument) or reads a computed key needs its whole
 * namespace.
 */
export function messagePathsInSource(
  source: string,
  constants: ReadonlyMap<string, string>,
  translationHooks: readonly string[] = ["useTranslations"],
): FileMessagePaths {
  const code = blankComments(source);
  const paths = new Set<string>();
  const unresolved: string[] = [];
  const bindings: Array<{ name: string; namespace: string; at: number }> = [];

  const hookCall = new RegExp(
    `(?<![\\w.$])(?:${translationHooks.join("|")})\\(([^)]*)\\)`,
    "g",
  );
  for (const match of code.matchAll(hookCall)) {
    const namespace = resolveNamespace(match[1] ?? "", constants);
    if (namespace === null) {
      // `cond ? "A.x" : "A.y"`: any of its literals, each whole.
      const choices = [...(match[1] ?? "").matchAll(/"([\w.]+)"/g)];
      if (choices.length === 0) {
        unresolved.push((match[1] ?? "").trim());
      }
      for (const choice of choices) {
        paths.add(choice[1] as string);
      }
      continue;
    }
    const declaration = /(?:const|let)\s+(\w+)\s*=\s*$/.exec(
      code.slice(0, match.index),
    );
    if (!declaration?.[1] || isTemplateNamespace(match[1] ?? "")) {
      paths.add(namespace);
      continue;
    }
    bindings.push({
      name: declaration[1],
      namespace,
      at:
        declaration.index +
        declaration[0].length -
        (/\w+\s*=\s*$/.exec(declaration[0])?.[0].length ?? 0),
    });
  }

  for (const name of new Set(bindings.map((binding) => binding.name))) {
    const declared = bindings.filter((binding) => binding.name === name);
    const usage = new RegExp(`(?<![\\w.$-])${name}(?![\\w$-])`, "g");
    for (const match of code.matchAll(usage)) {
      if (
        declared.some((binding) => binding.at === match.index) ||
        isInertUse(code, match.index, name)
      ) {
        continue;
      }
      // Components sit one after another, so the closest declaration above
      // a use is the one in scope.
      const above = declared.filter((binding) => binding.at < match.index);
      const namespaces = (above.length > 0 ? above.slice(-1) : declared).map(
        (binding) => binding.namespace,
      );
      const rest = code.slice(match.index + name.length);
      const call = /^(?:\.(\w+))?\s*\(/.exec(rest);
      const keys =
        call && (!call[1] || TRANSLATOR_METHODS.has(call[1]))
          ? literalKeys(rest.slice(call[0].length))
          : null;
      for (const namespace of namespaces) {
        for (const key of keys ?? [null]) {
          paths.add(key === null ? namespace : join(namespace, key));
        }
      }
    }
  }

  return { paths: [...paths].sort(), unresolved };
}

const IMPORT_SPECIFIER =
  /(?:^|[\s;])(?:import|export)\s+(?!type\s)(?:[^"';]*?\sfrom\s*)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;
/** Matched against source with comments blanked. */
const USE_CLIENT = /^\s*["']use client["']/;
const IMPORT_BINDING =
  /(?:^|[\s;])import\s+(?!type\s)([^"';]*?)\s+from\s*["']([^"']+)["']/gm;

/** Local names an import clause binds: `A, { B, C as D }` or `* as E`. */
function importedNames(clause: string): string[] {
  const named = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
  return [
    ...(/^\s*([\w$]+)\s*(?:,|$)/.exec(clause)?.slice(1) ?? []),
    ...(/\*\s+as\s+([\w$]+)/.exec(clause)?.slice(1) ?? []),
    ...named
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "" && !item.startsWith("type "))
      .map((item) => item.split(/\s+as\s+/).pop() as string),
  ];
}

export interface SourceGraphOptions {
  srcDir: string;
  /** tsconfig `paths`, longest prefix first: `["@/app/", "app/(app)/"]`. */
  aliases: ReadonlyArray<readonly [string, string]>;
}

/** An `import` statement's local names and the file it resolved to. */
export interface ImportBinding {
  names: string[];
  file: string;
}

interface SourceFile {
  /** Static imports that bind names, for matching JSX to the file it renders. */
  bindings: ImportBinding[];
  imports: string[];
  isClient: boolean;
  source: string;
}

export function createSourceGraph({ srcDir, aliases }: SourceGraphOptions) {
  const files = new Map<string, SourceFile>();

  function resolveImport(from: string, specifier: string): string | null {
    let base: string;
    if (specifier.startsWith(".")) {
      base = path.resolve(path.dirname(from), specifier);
    } else {
      const alias = aliases.find(([prefix]) => specifier.startsWith(prefix));
      if (!alias) {
        return null;
      }
      base = path.join(srcDir, alias[1] + specifier.slice(alias[0].length));
    }
    for (const suffix of ["", ".tsx", ".ts", "/index.tsx", "/index.ts"]) {
      const candidate = base + suffix;
      if (
        /\.tsx?$/.test(candidate) &&
        fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()
      ) {
        return candidate;
      }
    }
    return null;
  }

  function read(file: string): SourceFile {
    const cached = files.get(file);
    if (cached) {
      return cached;
    }
    const source = fs.readFileSync(file, "utf8");
    const code = blankComments(source);
    const imports = [...code.matchAll(IMPORT_SPECIFIER)]
      .map((match) => resolveImport(file, match[1] ?? match[2] ?? ""))
      .filter((resolved): resolved is string => resolved !== null);
    const bindings = [...code.matchAll(IMPORT_BINDING)].flatMap((match) => {
      const resolved = resolveImport(file, match[2] ?? "");
      const names = importedNames(match[1] ?? "");
      return resolved && names.length > 0 ? [{ names, file: resolved }] : [];
    });
    const entry = {
      bindings,
      imports,
      isClient: USE_CLIENT.test(code),
      source,
    };
    files.set(file, entry);
    return entry;
  }

  /**
   * Files `entry` loads, following static and dynamic imports, and the ones
   * among them that run on the client: every module from the first
   * `"use client"` file down.
   */
  function filesFrom(entry: string): { all: string[]; client: string[] } {
    const seen = new Set<string>();
    const all = new Set<string>();
    const client = new Set<string>();
    const stack: Array<[string, boolean]> = [[entry, false]];
    while (stack.length > 0) {
      const [file, parentIsClient] = stack.pop() as [string, boolean];
      const node = read(file);
      const isClient = parentIsClient || node.isClient;
      const key = `${isClient}:${file}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      all.add(file);
      if (isClient) {
        client.add(file);
      }
      for (const imported of node.imports) {
        stack.push([imported, isClient]);
      }
    }
    return { all: [...all].sort(), client: [...client].sort() };
  }

  return { filesFrom, read };
}
