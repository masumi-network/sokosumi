import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isMainnetOnlyPath } from "@/lib/network/network-switch-target";

const APP_DIR = path.resolve(import.meta.dirname, "..");
const PAGE_GUARD_PATTERN = /\b(?:MainnetOnlyNotice|PreprodStatusGate)\b/;

function collectPageFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectPageFiles(fullPath));
    } else if (entry.isFile() && entry.name === "page.tsx") {
      results.push(fullPath);
    }
  }
  return results;
}

function routeFromPageFile(filePath: string): string {
  const relDir = path.dirname(path.relative(APP_DIR, filePath));
  if (relDir === ".") return "/";
  const segments = relDir
    .split(path.sep)
    .filter((segment) => segment.length > 0 && !/^\(.+\)$/.test(segment))
    .map((segment) => (/^\[.*\]$/.test(segment) ? "sample" : segment));
  return `/${segments.join("/")}`;
}

describe("isMainnetOnlyPath guard", () => {
  it("matches every (app) page that gates on MainnetOnlyNotice or PreprodStatusGate", () => {
    const guardedPages = collectPageFiles(APP_DIR)
      .filter((filePath) =>
        PAGE_GUARD_PATTERN.test(readFileSync(filePath, "utf8")),
      )
      .map((filePath) => ({
        relPath: path.relative(APP_DIR, filePath),
        route: routeFromPageFile(filePath),
      }));

    expect(guardedPages.length).toBeGreaterThan(0);

    for (const { relPath, route } of guardedPages) {
      expect(isMainnetOnlyPath(route), `${relPath} -> ${route}`).toBe(true);
    }
  });
});
