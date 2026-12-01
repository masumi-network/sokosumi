// Tests for scripts/attach-release.sh, which the CLI publish workflow runs on
// a `cli-v*` tag. `gh` and `npm` are stubs on PATH that log their calls, so
// nothing here touches GitHub or the npm registry.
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

const SCRIPT = join(import.meta.dirname, "../../scripts/attach-release.sh");
const VERSION = "2.0.0";
const TGZ = `masumi_network-sokosumi-${VERSION}.tgz`;

interface Sandbox {
  /** The version in the package.json the script runs next to. */
  version?: string;
  /** The release already carries these assets (name → content). */
  releaseAssets?: Record<string, string>;
}

function run(tag: string, sandbox: Sandbox = {}) {
  const version = sandbox.version ?? VERSION;
  const tgz = `masumi_network-sokosumi-${version}.tgz`;
  const dir = mkdtempSync(join(tmpdir(), "soko-attach-"));
  const pkg = join(dir, "pkg");
  mkdirSync(pkg);
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@masumi_network/sokosumi", version }),
  );
  const bin = join(dir, "bin");
  const assets = join(dir, "release");
  const uploaded = join(dir, "uploaded");
  const log = join(dir, "calls.log");
  mkdirSync(bin);
  mkdirSync(assets);
  mkdirSync(uploaded);
  for (const [name, content] of Object.entries(sandbox.releaseAssets ?? {}))
    writeFileSync(join(assets, name), content);
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  stub(
    "gh",
    `echo "gh $*" >> "${log}"
case "$1 $2" in
  "release view") ls "${assets}" ;;
  "release download")
    dest=""; prev=""
    for a in "$@"; do [ "$prev" = "--dir" ] && dest="$a"; prev="$a"; done
    cp "${assets}"/* "$dest"/ ;;
  "release upload")
    shift 3
    for f in "$@"; do case "$f" in --*) ;; *) cp "$f" "${uploaded}"/ ;; esac; done ;;
  *) exit 1 ;;
esac`,
  );
  stub(
    "npm",
    `echo "npm $*" >> "${log}"
case "$1" in
  pack)
    dest=""; prev=""
    for a in "$@"; do [ "$prev" = "--pack-destination" ] && dest="$a"; prev="$a"; done
    printf 'packed tarball' > "$dest/${tgz}"
    echo "${tgz}" ;;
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
  return { ...result, calls, uploaded };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("a first run packs, then attaches the tarball and SHA256SUMS", () => {
  const r = run(`cli-v${VERSION}`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, /npm pack /);
  assert.equal(
    readFileSync(join(r.uploaded, "SHA256SUMS"), "utf8"),
    `${sha("packed tarball")}  ${TGZ}\n`,
  );
  assert.equal(readFileSync(join(r.uploaded, TGZ), "utf8"), "packed tarball");
  // The tarball goes up before SHA256SUMS, so SHA256SUMS means both are there.
  const uploads = r.calls
    .split("\n")
    .filter((l) => l.includes("release upload"));
  assert.equal(uploads.length, 2);
  assert.match(uploads[0], new RegExp(`${TGZ}`));
  assert.match(uploads[1], /SHA256SUMS/);
});

test("it never publishes to npm", () => {
  const r = run(`cli-v${VERSION}`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.calls, /npm (publish|view)/);
});

test("a rerun keeps the release's tarball and uploads nothing", () => {
  const r = run(`cli-v${VERSION}`, {
    releaseAssets: {
      [TGZ]: "released tarball",
      SHA256SUMS: `${sha("released tarball")}  ${TGZ}\n`,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.calls, /npm pack/);
  assert.doesNotMatch(r.calls, /release upload/);
  assert.match(r.stdout, /already has SHA256SUMS/);
});

test("a release tarball that doesn't match SHA256SUMS fails the run", () => {
  const r = run(`cli-v${VERSION}`, {
    releaseAssets: {
      [TGZ]: "tampered",
      SHA256SUMS: `${sha("released tarball")}  ${TGZ}\n`,
    },
  });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.calls, /release upload/);
});

test("a tag that doesn't match package.json is refused", () => {
  const r = run("cli-v0.0.1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`package\\.json says ${VERSION}`));
  assert.equal(r.calls, "");
});

test("anything but a cli-v<semver> tag is refused", () => {
  for (const tag of ["macos-v1.2.0", "cli-v2.0", "cli-v2.0.0;rm -rf /", ""]) {
    const r = run(tag);
    assert.notEqual(r.status, 0, tag);
    assert.equal(r.calls, "", tag);
  }
});
