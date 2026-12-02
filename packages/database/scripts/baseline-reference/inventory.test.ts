import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { reviewedMigrations } from "./replay-fixture.js";

const root = fileURLToPath(new URL("../../prisma/migrations", import.meta.url));

it("matches every migration input to its reviewed decision", () => {
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
  const reviewed = reviewedMigrations();
  expect(reviewed.map(([path]) => path)).toEqual(paths);
  for (const [path, digest, decision, sites] of reviewed) {
    expect(decision, path).toBeTruthy();
    expect(sites, path).toBeTruthy();
    expect(
      createHash("sha256")
        .update(readFileSync(join(root, path)))
        .digest("hex"),
      path,
    ).toBe(digest);
  }
});
