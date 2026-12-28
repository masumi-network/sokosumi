import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const read = (file) => readFile(path.join(repoRoot, file), "utf8");

describe("pnpm allowBuilds", () => {
  it("lists only packages the lockfile installs", async () => {
    const block = (await read("pnpm-workspace.yaml"))
      .split("\nallowBuilds:\n")[1]
      .split("\n\n")[0];
    const lockfile = await read("pnpm-lock.yaml");
    // Workspace packages have no `name@version` key in the lockfile.
    const names = [...block.matchAll(/^ {2}"?([^":#\s]+)"?:/gm)]
      .map((match) => match[1])
      .filter((name) => !name.startsWith("@sokosumi/"));

    assert.ok(names.length > 0, "no allowBuilds entries parsed");
    assert.deepEqual(
      names.filter(
        (name) =>
          !lockfile.includes(`\n  ${name}@`) &&
          !lockfile.includes(`\n  '${name}@`),
      ),
      [],
      "remove these allowBuilds entries from pnpm-workspace.yaml",
    );
  });
});
