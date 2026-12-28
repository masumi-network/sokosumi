#!/usr/bin/env node
/**
 * Vercel install for web, core, and cmo: the `installCommand` in each app's
 * vercel.json.
 *
 *   node ../../scripts/ci/vercel-install.mjs <pnpm filter>
 *
 * Runs `pnpm install --frozen-lockfile --filter <filter>...` from the
 * workspace root with the virtual store pinned to `node_modules/.pnpm` there.
 * Run from the app directory, a relative `virtualStoreDir` that reaches pnpm
 * from outside the repo resolves against the app (`apps/core/node_modules/.pnpm`),
 * and a filtered install on the restored build cache fails with
 * ERR_PNPM_UNEXPECTED_VIRTUAL_STORE (mainnet builds of bb596ff2cd).
 *
 * A filtered install refuses to relink a `node_modules` linked from another
 * virtual store, so a restored cache that records one, such as the cache a
 * build without that pin wrote, is deleted first and installed fresh.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

export const VIRTUAL_STORE_DIR = "node_modules/.pnpm";

const repoRoot = path.resolve(import.meta.dirname, "../..");

/**
 * Whether the root `node_modules` was linked from a virtual store other than
 * `<root>/node_modules/.pnpm`. A missing `.modules.yaml` is not stale; one
 * pnpm cannot read is.
 */
export function hasStaleVirtualStore(root = repoRoot) {
  const modulesDir = path.join(root, "node_modules");
  const manifest = path.join(modulesDir, ".modules.yaml");
  if (!existsSync(manifest)) {
    return false;
  }
  try {
    // pnpm writes `.modules.yaml` as JSON.
    const { virtualStoreDir } = JSON.parse(readFileSync(manifest, "utf8"));
    return (
      path.resolve(modulesDir, virtualStoreDir) !==
      path.join(root, VIRTUAL_STORE_DIR)
    );
  } catch {
    return true;
  }
}

/** The root `node_modules` and every workspace project's own. */
export function modulesDirs(root = repoRoot) {
  // shortcut: mirrors `packages` in pnpm-workspace.yaml (apps/*, packages/*); update both together.
  const projects = ["apps", "packages"].flatMap((group) =>
    readdirSync(path.join(root, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, group, entry.name)),
  );
  return [root, ...projects].map((dir) => path.join(dir, "node_modules"));
}

if (import.meta.main) {
  const filter = process.argv[2];
  if (!filter) {
    console.error("usage: vercel-install.mjs <pnpm filter>");
    process.exit(1);
  }
  if (hasStaleVirtualStore()) {
    console.log(
      "The restored node_modules is linked from another virtual store: removing it.",
    );
    for (const dir of modulesDirs()) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const result = spawnSync(
    "pnpm",
    [
      "install",
      "--frozen-lockfile",
      "--filter",
      `${filter}...`,
      "--fail-if-no-match",
      "--virtual-store-dir",
      VIRTUAL_STORE_DIR,
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
  process.exit(result.status ?? 1);
}
