// Tests for scripts/publish-npm.sh, which the CLI publish workflow runs after
// scripts/attach-release.sh. It stages the release on npm; a maintainer then
// approves it with 2FA. `gh` and `npm` are stubs on PATH that log their
// calls, so nothing here touches GitHub or the npm registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";

const SCRIPT = join(import.meta.dirname, "../../scripts/publish-npm.sh");
const VERSION = "2.0.0";
const TGZ = `masumi_network-sokosumi-${VERSION}.tgz`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const RELEASED = {
  [TGZ]: "released tarball",
  SHA256SUMS: `${sha("released tarball")}  ${TGZ}\n`,
};

interface Sandbox {
  /** The release carries these assets (name → content). */
  releaseAssets?: Record<string, string>;
  /** npm already has this version. */
  onNpm?: boolean;
  /** `npm view` fails without an answer (registry down). */
  viewFails?: boolean;
  publishFails?: boolean;
}

function run(tag: string, sandbox: Sandbox = {}) {
  const dir = mkdtempSync(join(tmpdir(), "soko-npm-"));
  const pkg = join(dir, "pkg");
  mkdirSync(pkg);
  // The checkout can be newer than the tag (a run started by hand from main).
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@masumi_network/sokosumi", version: "9.9.9" }),
  );
  const bin = join(dir, "bin");
  const assets = join(dir, "release");
  const log = join(dir, "calls.log");
  mkdirSync(bin);
  mkdirSync(assets);
  for (const [name, content] of Object.entries(
    sandbox.releaseAssets ?? RELEASED,
  ))
    writeFileSync(join(assets, name), content);
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  stub(
    "gh",
    `echo "gh $*" >> "${log}"
case "$1 $2" in
  "release download")
    dest=""; prev=""
    for a in "$@"; do [ "$prev" = "--dir" ] && dest="$a"; prev="$a"; done
    [ -n "$(ls "${assets}")" ] || { echo "no assets match" >&2; exit 1; }
    cp "${assets}"/* "$dest"/ ;;
  *) exit 1 ;;
esac`,
  );
  const version = tag.replace(/^cli-v/, "");
  stub(
    "npm",
    `echo "npm $*" >> "${log}"
case "$1" in
  view)
    ${sandbox.viewFails ? "echo 'npm error network' >&2; exit 1" : sandbox.onNpm ? `echo "${version}"` : "echo 'npm error code E404' >&2; exit 1"} ;;
  stage) [ "$2" = publish ] || exit 1; ${sandbox.publishFails ? "echo 'npm error code E409' >&2; exit 1" : "exit 0"} ;;
  publish) exit 1 ;;
  *) exit 1 ;;
esac`,
  );

  const result = spawnSync("/bin/sh", [SCRIPT, tag], {
    cwd: pkg,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: dir,
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
  return { ...result, calls };
}

test("it stages the release's own tarball with provenance, for a maintainer to approve", () => {
  const r = run(`cli-v${VERSION}`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /gh release download cli-v2\.0\.0 /);
  assert.match(
    r.calls,
    new RegExp(
      `npm stage publish \\S+/${TGZ} --provenance --access public --tag latest`,
    ),
  );
  assert.doesNotMatch(r.calls, /^npm publish/m);
  assert.doesNotMatch(r.calls, /npm pack/);
  assert.match(r.stdout, /npm stage approve/);
});

test("a release tarball that doesn't match SHA256SUMS stops before npm", () => {
  const r = run(`cli-v${VERSION}`, {
    releaseAssets: { ...RELEASED, [TGZ]: "tampered" },
  });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.calls, /npm (stage )?publish/);
});

test("a release without its assets stops before npm", () => {
  const r = run(`cli-v${VERSION}`, { releaseAssets: {} });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.calls, /npm (stage )?publish/);
});

test("a version already on npm is never published again", () => {
  const r = run(`cli-v${VERSION}`, { onNpm: true });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.calls, /npm (stage )?publish/);
  assert.match(r.stdout, /already on npm/);
});

test("a registry that can't answer leaves the decision to npm", () => {
  // npm itself refuses to stage or publish over an existing version.
  const r = run(`cli-v${VERSION}`, { viewFails: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /npm stage publish/);
});

test("a failed stage fails the run and says how to find a version staged before", () => {
  const r = run(`cli-v${VERSION}`, { publishFails: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /npm stage list @masumi_network\/sokosumi/);
});

test("a prerelease publishes under the next dist-tag, never latest", () => {
  const tgz = "masumi_network-sokosumi-2.1.0-rc.1.tgz";
  const r = run("cli-v2.1.0-rc.1", {
    releaseAssets: { [tgz]: "rc", SHA256SUMS: `${sha("rc")}  ${tgz}\n` },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, / --tag next\n/);
});

test("anything but a cli-v<semver> tag is refused", () => {
  for (const tag of ["macos-v1.2.0", "cli-v2.0", "cli-v2.0.0;rm -rf /", ""]) {
    const r = run(tag);
    assert.notEqual(r.status, 0, tag);
    assert.equal(r.calls, "", tag);
  }
});
