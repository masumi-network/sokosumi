import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

/**
 * CMO reads Cuso's overview in parts (shell, `/calendar`, `/updates`,
 * `/brand-brain`), as its poll does. Core's whole overview grows with the
 * month (1.5 MB for a big one) and made every page open and every action
 * wait for it, so only `fullOverviewOf`, the fallback for a Core without
 * `/shell`, may call it.
 */
const SRC = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

it("calls Core's whole overview only from fullOverviewOf", () => {
  const calls = sources(SRC).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return [...text.matchAll(/getCmoOverviewForProject\(/g)].map((call) => {
      // The function the call sits in: the last one declared before it.
      const declared = text.slice(0, call.index).matchAll(/function (\w+)\(/g);
      return `${relative(SRC, file)}:${[...declared].at(-1)?.[1]}`;
    });
  });
  expect(calls).toEqual(["app/cmo-actions.ts:fullOverviewOf"]);
});
