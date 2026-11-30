import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "vitest";

const scripts = join(import.meta.dirname, "..");

describe.skipIf(process.platform !== "darwin")("macOS appcast checks", () => {
  let work: string;
  let env: NodeJS.ProcessEnv;

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "sokosumi-appcast-"));
    const publicKey = execFileSync(
      join(scripts, "appcast-test-fixtures.sh"),
      [work],
      { encoding: "utf8" },
    ).trim();
    env = { ...process.env, SPARKLE_ED_PUBLIC_KEY: publicKey };
  });

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  function run(script: string, ...args: string[]) {
    const result = spawnSync(join(scripts, script), args, {
      encoding: "utf8",
      env,
    });
    assert.ifError(result.error);
    return {
      status: result.status,
      stdout: result.stdout,
      output: `${result.stdout}\n${result.stderr}`,
    };
  }

  function checkAppcast(appcast: string, image = "Sokosumi.dmg") {
    return run(
      "check-appcast.sh",
      join(work, appcast),
      join(work, image),
      join(work, "Sokosumi.app"),
      join(work, "CHANGELOG.md"),
    );
  }

  test.each([
    ["1.1.0", "reads the linked version heading"],
    ["1.0.0", "reads the first release's unlinked heading"],
  ])("release notes for %s %s", (version) => {
    const result = run("release-notes.sh", join(work, "CHANGELOG.md"), version);
    assert.equal(result.status, 0, result.output);
    const expected = readFileSync(join(work, `notes-${version}.txt`), "utf8");
    assert.equal(result.stdout.replace(/\n+$/, ""), expected);
  });

  test("rejects a version the changelog lacks", () => {
    const result = run("release-notes.sh", join(work, "CHANGELOG.md"), "1.2.0");
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /no section for 1\.2\.0/);
  });

  test("accepts the signed appcast for its disk image", () => {
    const result = checkAppcast("good.xml");
    assert.equal(result.status, 0, result.output);
  });

  test.each([
    [
      "a signature from another key",
      "other-key.xml",
      "signature does not verify",
    ],
    [
      "a disk image changed after signing",
      "good.xml",
      "signature does not verify",
      "tampered.dmg",
    ],
    ["a length that differs from the disk image", "length.xml", "length"],
    [
      "an item pointing at the mutable macos-latest copy",
      "mutable-url.xml",
      "macos-v1.1.0",
    ],
    [
      "a build number that differs from the app",
      "build.xml",
      "sparkle:version",
    ],
    [
      "a version that differs from the app",
      "short.xml",
      "sparkle:shortVersionString",
    ],
    ["notes from another version's section", "old-notes.xml", "description"],
    ["notes without the release link", "no-link.xml", "description"],
    ["an appcast with more than one item", "two-items.xml", "one item"],
  ])("rejects %s", (_name, appcast, reason, image?: string) => {
    const result = checkAppcast(appcast, image);
    assert.notEqual(result.status, 0, result.output);
    assert.ok(result.output.includes(reason), result.output);
  });

  test("names the failure when codesign cannot read the exported app", () => {
    const result = run("check-exported-app.sh", join(work, "Unsigned.app"));
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /::error::codesign/);
  });
});
