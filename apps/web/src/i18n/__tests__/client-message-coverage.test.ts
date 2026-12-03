import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as bags from "@/i18n/message-namespaces";

import en from "../../../messages/en.json";
import {
  createSourceGraph,
  messagePathsInSource,
} from "./client-message-paths";

const SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const APP_DIR = path.join(SRC_DIR, "app");

/** tsconfig `paths`, most specific first. */
const ALIASES = [
  ["@/app/", "app/(app)/"],
  ["@/auth/", "app/(auth)/"],
  ["@/api/", "app/api/"],
  ["@/", ""],
] as const;

/** Hooks that take a namespace the way `useTranslations` does. */
const TRANSLATION_HOOKS = ["useTranslations", "useSeoResultTranslations"];

interface DynamicNamespace {
  /** The prop or hook its callers name the namespace with. */
  passedAs?: string;
  /** Namespaces it reads whatever the caller passes. */
  always?: readonly string[];
}

/**
 * Client modules whose namespace is not a literal. A route that renders one
 * needs every namespace the route's own files pass it, plus `always`.
 */
const DYNAMIC_NAMESPACES: Record<string, DynamicNamespace> = {
  "app/(auth)/components/form/form-fields.tsx": { passedAs: "namespace" },
  "components/billing/stripe-billing-information-content.tsx": {
    passedAs: "translationNamespace",
  },
  "components/coworker-access/coworker-access-list.tsx": {
    passedAs: "namespace",
  },
  "components/coworker-access/workspace-access-row.tsx": {
    passedAs: "statusNamespace",
  },
  "components/vendor-grants/vendor-grant-create-form.tsx": {
    passedAs: "namespace",
  },
  "components/vendor-grants/vendor-grant-vendor-list.tsx": {
    passedAs: "namespace",
  },
  "hooks/effects/use-files-archive-download.ts": {
    passedAs: "useFilesArchiveDownload",
    always: ["Components.FilesArchive"],
  },
  // Its callers are read as translation hooks (TRANSLATION_HOOKS).
  "i18n/use-seo-result-translations.tsx": {},
  // Notification keys come from Core: `Library.Notifications.*` or `notifications.*`.
  "lib/utils/notification-message.ts": { always: ["Library", "notifications"] },
};

/** Literal namespaces `files` pass a dynamic module's prop or hook. */
function passedNamespaces(passedAs: string, files: readonly string[]) {
  const pattern = new RegExp(
    `\\b${passedAs}(?:\\s*[=:]\\s*\\{?|\\()\\s*["'\`]([\\w.]+)["'\`]`,
    "g",
  );
  return files.flatMap((file) =>
    [...fs.readFileSync(file, "utf8").matchAll(pattern)].map(
      (match) => match[1] as string,
    ),
  );
}

const ROUTE_FILE =
  /^(page|layout|loading|error|not-found|template|default|global-error)\.tsx?$/;
const BOUNDARY = /<ClientMessageBoundary\s+paths=\{([^}]*)\}/;

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : routeFiles(full);
    }
    return ROUTE_FILE.test(entry.name) ? [full] : [];
  });
}

function exportedStringConstants(
  dir: string,
  into = new Map<string, string>(),
) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      exportedStringConstants(full, into);
    } else if (/\.tsx?$/.test(entry.name)) {
      const source = fs.readFileSync(full, "utf8");
      for (const match of source.matchAll(
        /export const ([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g,
      )) {
        into.set(match[1] as string, match[2] as string);
      }
    }
  }
  return into;
}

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
      : (bags as Record<string, unknown>)[name];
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

/** The bag a layout or page opens for what it renders, if any. */
function boundaryPaths(file: string): string[] {
  const source = fs.readFileSync(file, "utf8");
  if (source.includes("<RootIntlTree")) {
    return [...bags.GLOBAL_MESSAGE_PATHS];
  }
  const match = BOUNDARY.exec(source);
  return match?.[1] ? evaluatePaths(match[1], source) : [];
}

/** Nested boundaries add to the bag above them, so a route sees the union. */
function pathsAvailableTo(routeFile: string): string[] {
  const available = boundaryPaths(routeFile);
  let dir = path.dirname(routeFile);
  while (dir.startsWith(APP_DIR)) {
    for (const name of ["layout.tsx", "layout.ts"]) {
      const layout = path.join(dir, name);
      if (layout !== routeFile && fs.existsSync(layout)) {
        available.push(...boundaryPaths(layout));
      }
    }
    dir = path.dirname(dir);
  }
  return available;
}

function hasMessage(messagePath: string): boolean {
  let node: unknown = en;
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

describe("client message bags", () => {
  const graph = createSourceGraph({ srcDir: SRC_DIR, aliases: ALIASES });
  const constants = exportedStringConstants(SRC_DIR);

  function requiredPaths(file: string, routeFiles: readonly string[]) {
    const relative = path.relative(SRC_DIR, file);
    const { paths, unresolved } = messagePathsInSource(
      graph.read(file).source,
      constants,
      TRANSLATION_HOOKS,
    );
    const dynamic = DYNAMIC_NAMESPACES[relative];
    const unlisted = unresolved.length > 0 && !dynamic;
    // A key that is not in the catalog is a missing message, not a bag gap.
    return [
      ...(unlisted
        ? [`add to DYNAMIC_NAMESPACES (${unresolved.join(", ")})`]
        : []),
      ...paths.filter(hasMessage),
      ...(dynamic?.always ?? []),
      ...(dynamic?.passedAs
        ? passedNamespaces(dynamic.passedAs, routeFiles)
        : []),
    ];
  }

  it("ship every message path a route's client components read", () => {
    const gaps: string[] = [];
    for (const routeFile of routeFiles(APP_DIR)) {
      const available = pathsAvailableTo(routeFile);
      const { all, client } = graph.filesFrom(routeFile);
      for (const clientFile of client) {
        for (const messagePath of requiredPaths(clientFile, all)) {
          if (!isCovered(messagePath, available)) {
            gaps.push(
              `${path.relative(APP_DIR, routeFile)} → ${path.relative(SRC_DIR, clientFile)}: ${messagePath}`,
            );
          }
        }
      }
    }

    expect([...new Set(gaps)]).toEqual([]);
  });

  it("names only modules that still read a dynamic namespace", () => {
    const stale = Object.keys(DYNAMIC_NAMESPACES).filter((relative) => {
      const file = path.join(SRC_DIR, relative);
      return (
        !fs.existsSync(file) ||
        messagePathsInSource(
          fs.readFileSync(file, "utf8"),
          constants,
          TRANSLATION_HOOKS,
        ).unresolved.length === 0
      );
    });

    expect(stale).toEqual([]);
  });
});
