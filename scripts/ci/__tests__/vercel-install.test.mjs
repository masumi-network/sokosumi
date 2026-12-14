import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import { hasStaleVirtualStore, modulesDirs } from "../vercel-install.mjs";

async function workspace(virtualStoreDir) {
  const root = await mkdtemp(path.join(tmpdir(), "vercel-install-"));
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await mkdir(path.join(root, "apps", "core"), { recursive: true });
  await mkdir(path.join(root, "packages", "utils"), { recursive: true });
  if (virtualStoreDir !== undefined) {
    await writeFile(
      path.join(root, "node_modules", ".modules.yaml"),
      typeof virtualStoreDir === "string"
        ? JSON.stringify({ virtualStoreDir })
        : "not json",
    );
  }
  return root;
}

describe("hasStaleVirtualStore", () => {
  it("keeps a cache linked from the root virtual store", async () => {
    assert.equal(hasStaleVirtualStore(await workspace(".pnpm")), false);
  });

  it("keeps a missing cache", async () => {
    assert.equal(hasStaleVirtualStore(await workspace()), false);
  });

  it("drops a cache linked from an app's virtual store", async () => {
    const root = await workspace("../apps/core/node_modules/.pnpm");
    assert.equal(hasStaleVirtualStore(root), true);
  });

  it("drops a cache it cannot read", async () => {
    assert.equal(hasStaleVirtualStore(await workspace(null)), true);
  });
});

describe("modulesDirs", () => {
  it("lists the root and every workspace project", async () => {
    const root = await workspace();
    assert.deepEqual(modulesDirs(root), [
      path.join(root, "node_modules"),
      path.join(root, "apps", "core", "node_modules"),
      path.join(root, "packages", "utils", "node_modules"),
    ]);
  });
});
