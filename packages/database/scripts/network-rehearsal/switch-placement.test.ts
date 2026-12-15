import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { packageRoot } from "../network-deploy/artifact.js";

const read = (path: string) => readFileSync(join(packageRoot, path));
const gitBlob = (bytes: Buffer) =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

it("freezes the move's placement at the switch commit source.json records", () => {
  const { inputs } = JSON.parse(
    read("network-migrations/source.json").toString(),
  );
  expect(gitBlob(read("network-migrations/switch-placement.json"))).toBe(
    inputs["packages/database/prisma/network-tables.json"],
  );
});
