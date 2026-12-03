import fs from "node:fs";
import path from "node:path";

import {
  blankComments,
  createSourceGraph,
  messagePathsInSource,
  type SourceGraphOptions,
} from "./client-message-paths";

/**
 * Which message paths each route's client components read that the client
 * message bags around them do not ship. Used by client-message-coverage.test.ts
 * on the real app and by its fixture tests on small trees.
 */

export interface DynamicNamespace {
  /** The prop or hook its callers name the namespace with. */
  passedAs?: string;
  /** Namespaces it reads whatever the caller passes. */
  always?: readonly string[];
}

export interface CoverageOptions extends SourceGraphOptions {
  /** Hooks that take a namespace the way `useTranslations` does. */
  translationHooks: readonly string[];
  /** Client modules whose namespace is not a literal, by path under srcDir. */
  dynamicNamespaces: Record<string, DynamicNamespace>;
  /** The `message-namespaces` module: named bags and `ROUTE_MESSAGE_PATHS`. */
  bags: Record<string, unknown>;
  /** The English catalog; a key it lacks is a missing message, not a bag gap. */
  catalog: unknown;
}

const ROUTE_FILE =
  /^(page|layout|loading|error|not-found|template|default|global-error)\.tsx?$/;
const BOUNDARY_TAG = /<(ClientMessageBoundary|RootIntlTree)\b/g;
const PATHS_PROP = /\s+paths=\{([^}]*)\}/y;
const IMPORT_STATEMENT = /(?:^|[\s;])import\s[^;]*?["'][^"']+["'];?/gm;

interface BoundaryBlock {
  /** The boundary component, which renders its own modules inside its bag. */
  tag: string;
  paths: string[];
  /** What the boundary wraps, between its opening and closing tags. */
  content: string;
  start: number;
  end: number;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : routeFiles(full);
    }
    return ROUTE_FILE.test(entry.name) ? [full] : [];
  });
}

/**
 * Exported `UPPER_CASE` string constants by name. A name two files export
 * with different values is left out, so it reads as unresolved.
 */
export function exportedStringConstants(
  dir: string,
  into = new Map<string, string>(),
  clashing = new Set<string>(),
) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      exportedStringConstants(full, into, clashing);
    } else if (/\.tsx?$/.test(entry.name)) {
      const source = fs.readFileSync(full, "utf8");
      for (const match of source.matchAll(
        /export const ([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g,
      )) {
        const [, name, value] = match as unknown as [string, string, string];
        if (
          clashing.has(name) ||
          (into.has(name) && into.get(name) !== value)
        ) {
          clashing.add(name);
          into.delete(name);
        } else {
          into.set(name, value);
        }
      }
    }
  }
  return into;
}

function hasMessage(catalog: unknown, messagePath: string): boolean {
  let node = catalog;
  for (const part of messagePath.split(".")) {
    if (typeof node !== "object" || node === null) {
      return false;
    }
    node = (node as Record<string, unknown>)[part];
  }
  return node !== undefined;
}

function isCovered(messagePath: string, available: readonly string[]) {
  return available.some(
    (bagPath) =>
      messagePath === bagPath || messagePath.startsWith(`${bagPath}.`),
  );
}

/**
 * Bags around a module, one layer per file that opens a boundary. A layer
 * lists every boundary the module renders under in that file; a path is
 * covered when some layer ships it under each of them.
 */
type Layers = ReadonlyArray<ReadonlyArray<readonly string[]>>;

function isCoveredByLayers(messagePath: string, layers: Layers) {
  return layers.some(
    (layer) =>
      layer.length > 0 && layer.every((paths) => isCovered(messagePath, paths)),
  );
}

/** The text between the bracket at `open` and its match; -1 if unbalanced. */
function matchingBracket(code: string, open: number): number {
  const pair = { "(": ")", "{": "}" } as const;
  const opener = code[open] as keyof typeof pair;
  let depth = 0;
  for (let index = open; index < code.length; index++) {
    if (code[index] === opener) {
      depth++;
    } else if (code[index] === pair[opener] && --depth === 0) {
      return index;
    }
  }
  return -1;
}

/** Each `<Name ...>` opening tag in `code`, braces balanced. */
function openingTags(code: string, name: string): string[] {
  const tags: string[] = [];
  const pattern = new RegExp(`<${escapeRegExp(name)}(?![\\w$.])`, "g");
  for (const match of code.matchAll(pattern)) {
    let index = match.index + match[0].length;
    while (index < code.length && code[index] !== ">") {
      index =
        code[index] === "{" ? matchingBracket(code, index) + 1 : index + 1;
      if (index === 0) {
        break;
      }
    }
    tags.push(code.slice(match.index, index + 1));
  }
  return tags;
}

export function findMessageGaps(options: CoverageOptions): string[] {
  const { srcDir, bags, catalog, dynamicNamespaces, translationHooks } =
    options;
  const appDir = path.join(srcDir, "app");
  const graph = createSourceGraph(options);
  const constants = exportedStringConstants(srcDir);

  function evaluatePaths(expression: string, source: string): string[] {
    const named = (name: string): string[] => {
      const local = /^\w+$/.test(name)
        ? new RegExp(`const ${name}\\s*=\\s*(\\[[^\\]]*\\])`).exec(source)
        : null;
      if (local?.[1]) {
        return evaluatePaths(local[1], source);
      }
      const route = /^ROUTE_MESSAGE_PATHS(?:\.([\w]+)|\["([\w-]+)"\])$/.exec(
        name,
      );
      const value = route
        ? (bags.ROUTE_MESSAGE_PATHS as Record<string, unknown>)[
            route[1] ?? route[2] ?? ""
          ]
        : bags[name];
      if (!Array.isArray(value)) {
        throw new Error(`Unknown message bag ${name}`);
      }
      return value as string[];
    };
    const trimmed = expression.trim();
    if (!trimmed.startsWith("[")) {
      return named(trimmed);
    }
    return trimmed
      .slice(1, -1)
      .replace(/\/\/[^\n]*/g, "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .flatMap((part) =>
        part.startsWith("...")
          ? named(part.slice(3))
          : [JSON.parse(part) as string],
      );
  }

  const blockCache = new Map<string, BoundaryBlock[]>();

  /**
   * The message boundaries a layout or page renders, each with what it wraps.
   * shortcut: a boundary's close is its first `</Tag>`, so a file cannot nest
   * two boundaries of the same tag; split the file if one ever needs to.
   */
  function boundaryBlocks(file: string): BoundaryBlock[] {
    const cached = blockCache.get(file);
    if (cached) {
      return cached;
    }
    const code = blankComments(graph.read(file).source);
    const blocks: BoundaryBlock[] = [];
    for (const match of code.matchAll(BOUNDARY_TAG)) {
      const tag = match[1] as string;
      let paths = (bags.GLOBAL_MESSAGE_PATHS ?? []) as string[];
      let cursor = match.index + match[0].length;
      if (tag === "ClientMessageBoundary") {
        PATHS_PROP.lastIndex = cursor;
        const prop = PATHS_PROP.exec(code);
        if (!prop?.[1]) {
          throw new Error(`Unreadable ClientMessageBoundary paths in ${file}`);
        }
        paths = evaluatePaths(prop[1], code);
        cursor = PATHS_PROP.lastIndex;
      }
      const open = code.indexOf(">", cursor);
      const close = code.indexOf(`</${tag}>`, open);
      if (code[open - 1] === "/" || close === -1) {
        continue;
      }
      blocks.push({
        tag,
        paths,
        content: code.slice(open + 1, close),
        start: open + 1,
        end: close,
      });
    }
    blockCache.set(file, blocks);
    return blocks;
  }

  /**
   * The bags a layout opens around `slot`, or a problem when it renders the
   * slot anywhere outside its boundaries (an early `return children`, a
   * sibling) or has a shape the guard does not read.
   */
  function layoutLayer(
    layout: string,
    slot: string,
  ): { layer: string[][] } | { problem: string } | null {
    const blocks = boundaryBlocks(layout);
    if (blocks.length === 0) {
      return null;
    }
    let code = blankComments(graph.read(layout).source);
    for (const block of blocks) {
      code =
        code.slice(0, block.start) +
        " ".repeat(block.end - block.start) +
        code.slice(block.end);
    }
    const relative = path.relative(appDir, layout);
    const head = /export default (?:async\s+)?function\s*[\w$]*\s*\(/.exec(
      code,
    );
    const paramsEnd = head
      ? matchingBracket(code, head.index + head[0].length - 1)
      : -1;
    const bodyStart = paramsEnd === -1 ? -1 : code.indexOf("{", paramsEnd);
    const bodyEnd = bodyStart === -1 ? -1 : matchingBracket(code, bodyStart);
    if (bodyEnd === -1) {
      return {
        problem: `${relative}: export the layout as \`export default function\` so the guard can read where it renders ${slot}`,
      };
    }
    const reference = new RegExp(`(?<![\\w$])${slot}(?![\\w$])`);
    if (reference.test(code.slice(bodyStart, bodyEnd))) {
      return {
        problem: `${relative}: renders ${slot} outside its ClientMessageBoundary; wrap every branch that renders it`,
      };
    }
    const rendersSlot = new RegExp(`\\{\\s*${slot}\\s*\\}`);
    const wrapping = blocks.filter((block) => rendersSlot.test(block.content));
    return wrapping.length > 0
      ? { layer: wrapping.map((block) => block.paths) }
      : null;
  }

  /**
   * Bag layers the layouts above `routeFile` open around it. A layout counts
   * only when every place it renders the route's slot (`{children}`, or
   * `{modal}` under `@modal`) sits inside a boundary.
   */
  function layoutLayersAbove(routeFile: string) {
    const layers: string[][][] = [];
    const problems: string[] = [];
    let dir = path.dirname(routeFile);
    while (dir.startsWith(appDir)) {
      const first = path.relative(dir, routeFile).split(path.sep)[0] ?? "";
      const slot = first.startsWith("@") ? first.slice(1) : "children";
      for (const name of ["layout.tsx", "layout.ts"]) {
        const layout = path.join(dir, name);
        if (layout !== routeFile && fs.existsSync(layout)) {
          const result = layoutLayer(layout, slot);
          if (result && "problem" in result) {
            problems.push(result.problem);
          } else if (result) {
            layers.push(result.layer);
          }
        }
      }
      dir = path.dirname(dir);
    }
    return { layers, problems };
  }

  /**
   * Entry modules a route file renders, each with the bags around it: the
   * layouts' bags, plus the route's own boundary for an import it renders
   * only inside that boundary.
   */
  function routeEntries(
    routeFile: string,
    above: Layers,
  ): Array<{ file: string; layers: Layers }> {
    const node = graph.read(routeFile);
    if (node.isClient) {
      return [{ file: routeFile, layers: above }];
    }
    const blocks = boundaryBlocks(routeFile);
    let outside = blankComments(node.source);
    for (const block of blocks) {
      outside =
        outside.slice(0, block.start) +
        " ".repeat(block.end - block.start) +
        outside.slice(block.end);
    }
    outside = outside.replace(IMPORT_STATEMENT, " ");
    const bound = new Set<string>();
    const entries = node.bindings.map(({ names, file }) => {
      bound.add(file);
      const usedOutside = names.some(
        (name) =>
          !blocks.some((block) => block.tag === name) &&
          new RegExp(`(?<![\\w$.])${escapeRegExp(name)}(?![\\w$])`).test(
            outside,
          ),
      );
      // Every boundary it renders under in this file must ship what it reads.
      const own = usedOutside
        ? []
        : blocks
            .filter((block) =>
              names.some(
                (name) =>
                  name === block.tag ||
                  new RegExp(`<${escapeRegExp(name)}(?![\\w$])`).test(
                    block.content,
                  ),
              ),
            )
            .map((block) => block.paths);
      return { file, layers: own.length > 0 ? [...above, own] : above };
    });
    for (const file of node.imports) {
      if (!bound.has(file)) {
        entries.push({ file, layers: above });
      }
    }
    return entries;
  }

  /**
   * Namespaces `files` pass a dynamic module's prop (`namespace="A.B"`) or
   * hook (`useX("A.B")`). Only a string literal or a top-level `UPPER_CASE`
   * string constant is read. Any other expression, or a spread into one of
   * these components that the prop does not follow, is reported, so a
   * namespace the guard cannot see fails instead of passing.
   */
  function passedNamespaces(passedAs: string, files: readonly string[]) {
    const pattern = new RegExp(
      `(?<![\\w$.])${passedAs}(?:=(?:"([^"]*)"|'([^']*)'|\\{([^}]*)\\})|\\(([^)]*)\\))`,
      "g",
    );
    const takers = new Set(
      Object.entries(dynamicNamespaces)
        .filter(([, dynamic]) => dynamic.passedAs === passedAs)
        .map(([relative]) => path.join(srcDir, relative)),
    );
    return files.flatMap((file) => {
      const relative = path.relative(srcDir, file);
      if (dynamicNamespaces[relative]) {
        // Its own definition, or forwarding its prop to another one.
        return [];
      }
      const node = graph.read(file);
      const code = blankComments(node.source);
      const imported = new Set(
        node.bindings.flatMap((binding) => binding.names),
      );
      const spreads = node.bindings
        .filter((binding) => takers.has(binding.file))
        .flatMap((binding) => binding.names)
        .flatMap((name) =>
          openingTags(code, name)
            .filter((tag) => {
              const spread = tag.lastIndexOf("{...");
              return (
                spread !== -1 &&
                !new RegExp(`\\s${passedAs}=`).test(tag.slice(spread))
              );
            })
            .map(
              () =>
                `spreads props into <${name}> in ${relative}; pass ${passedAs} after the spread`,
            ),
        );
      const passed = [...code.matchAll(pattern)].flatMap((match) => {
        const literal = match[1] ?? match[2];
        if (literal !== undefined) {
          return [literal];
        }
        const expression = (match[3] ?? match[4] ?? "")
          .trim()
          .replace(/,$/, "")
          .trim();
        if (expression === "" && match[4] !== undefined) {
          return [];
        }
        const quoted = /^(?:"([\w.]+)"|'([\w.]+)'|`([\w.]+)`)$/.exec(
          expression,
        );
        let resolved = quoted?.slice(1).find(Boolean);
        if (!resolved && /^[A-Z][A-Z0-9_]*$/.test(expression)) {
          const declarations = code.match(
            new RegExp(`\\b(?:const|let|var)\\s+${expression}\\b`, "g"),
          );
          const local = new RegExp(
            `^\\s*(?:export\\s+)?const ${expression}\\s*(?::[^=\\n]+)?=\\s*["']([\\w.]+)["']`,
            "m",
          ).exec(code);
          resolved =
            declarations?.length === 1
              ? local?.[1]
              : !declarations && imported.has(expression)
                ? constants.get(expression)
                : undefined;
        }
        if (resolved) {
          return [resolved];
        }
        const call =
          match[3] === undefined ? `(${expression})` : `={${expression}}`;
        return [
          `unresolved ${passedAs}${call} in ${relative}; pass a string literal or a top-level UPPER_CASE string constant`,
        ];
      });
      return [...spreads, ...passed];
    });
  }

  function requiredPaths(file: string, files: readonly string[]) {
    const relative = path.relative(srcDir, file);
    const { paths, unresolved } = messagePathsInSource(
      graph.read(file).source,
      constants,
      translationHooks,
    );
    const dynamic = dynamicNamespaces[relative];
    const unlisted = unresolved.length > 0 && !dynamic;
    return [
      ...(unlisted
        ? [`add to DYNAMIC_NAMESPACES (${unresolved.join(", ")})`]
        : []),
      // shortcut: a key missing from en.json is skipped, so a key absent from
      // every catalog passes here and messages:parity; only a render shows it.
      ...paths.filter((messagePath) => hasMessage(catalog, messagePath)),
      ...(dynamic?.always ?? []),
      ...(dynamic?.passedAs ? passedNamespaces(dynamic.passedAs, files) : []),
    ];
  }

  const reach = new Map<string, ReturnType<typeof graph.filesFrom>>();
  function filesFrom(entry: string) {
    let files = reach.get(entry);
    if (!files) {
      files = graph.filesFrom(entry);
      reach.set(entry, files);
    }
    return files;
  }

  const gaps = new Set<string>();
  for (const routeFile of routeFiles(appDir)) {
    const { all } = filesFrom(routeFile);
    const { layers: above, problems } = layoutLayersAbove(routeFile);
    for (const problem of problems) {
      gaps.add(problem);
    }
    for (const { file, layers } of routeEntries(routeFile, above)) {
      for (const clientFile of filesFrom(file).client) {
        for (const messagePath of requiredPaths(clientFile, all)) {
          if (!isCoveredByLayers(messagePath, layers)) {
            gaps.add(
              `${path.relative(appDir, routeFile)} → ${path.relative(srcDir, clientFile)}: ${messagePath}`,
            );
          }
        }
      }
    }
  }
  return [...gaps].sort();
}
