import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { fixtureGitEnv } from "./fixture-git-env.mjs";

const scripts = path.resolve(import.meta.dirname, "..");
let dir;
let repo;
let env;

/** Put a fake command first on the PATH; it records its arguments. */
function fake(name, body) {
  const file = path.join(dir, "bin", name);
  writeFileSync(
    file,
    `#!/bin/bash\necho "$*" >>"${dir}/${name}.calls"\n${body}`,
  );
  chmodSync(file, 0o755);
}
const calls = (name) => {
  const file = path.join(dir, `${name}.calls`);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
const run = (script, ...args) =>
  spawnSync("bash", [path.join("scripts/ci", script), ...args], {
    cwd: repo,
    env,
    encoding: "utf8",
  });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "quick-check-"));
  repo = path.join(dir, "repo");
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(repo, "scripts/ci"), { recursive: true });
  for (const file of [
    "quick-check.sh",
    "quick-check-instabox.sh",
    "core-near-tests.mjs",
  ]) {
    cpSync(path.join(scripts, file), path.join(repo, "scripts/ci", file));
  }
  env = {
    ...fixtureGitEnv(),
    PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
    TMPDIR: dir,
  };
  const git = (...args) => execFileSync("git", args, { cwd: repo, env });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "base");
  git("remote", "add", "origin", repo);
  git("fetch", "-q", "origin");
  fake("docker", "exit 0");
  fake("pnpm", "exit 0");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("passes when every step passes, and runs all tests in scripts/", () => {
  const { status, stdout } = run("quick-check.sh");
  expect(stdout).toMatch(/guards +ok/);
  expect(status).toBe(0);
  expect(calls("pnpm").split("\n")).toContain("test:scripts");
});

it("fails when a step fails", () => {
  fake("pnpm", '[ "$1" != typecheck ]');
  const { status, stdout } = run("quick-check.sh");
  expect(stdout).toMatch(/typecheck +FAILED/);
  expect(status).toBe(1);
});

it("fails when a background step is killed before it records a result", () => {
  fake("pnpm", '[ "$1" != check ] || kill -9 "$PPID"');
  const { status, stdout } = run("quick-check.sh");
  expect(stdout).toContain("guards FAILED: it ended without a result");
  expect(status).toBe(1);
});

it("runs every PostgreSQL test for a Prisma file Git does not track yet", () => {
  fake("docker", '[ "$1" != port ] || echo 127.0.0.1:5432');
  mkdirSync(path.join(repo, "packages/database/prisma"), { recursive: true });
  writeFileSync(path.join(repo, "packages/database/prisma/new.sql"), "");
  expect(run("quick-check.sh").status).toBe(0);
  expect(calls("pnpm")).toContain("--maxWorkers=100% .postgres.test.ts");
});

it("refuses uncommitted changes before it creates a machine", () => {
  fake("instabox", "exit 0");
  writeFileSync(path.join(repo, "new.txt"), "");
  const { status, stderr } = run("quick-check-instabox.sh");
  expect(stderr).toContain("Commit your changes first");
  expect(status).toBe(1);
  expect(calls("instabox")).toBe("");
});

it.each(["SIGTERM", "SIGINT"])("deletes the machine on %s", async (signal) => {
  const have = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    env,
    encoding: "utf8",
  }).trim();
  execFileSync("git", ["commit", "-qm", "change", "--allow-empty"], {
    cwd: repo,
    env,
  });
  fake(
    "instabox",
    `case "$*" in
      *rev-parse*) echo ${have} ;;
      *--background*) echo '{"jobId":"job"}' ;;
      jobs*) echo following; exec sleep 60 ;;
    esac`,
  );
  const child = spawn("bash", ["scripts/ci/quick-check-instabox.sh"], {
    cwd: repo,
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  await new Promise((resolve) => child.stdout.once("data", resolve));
  child.kill(signal);
  expect(await exited).toBe(130);
  const box = calls("instabox").match(/^create --name (\S+)/m)[1];
  expect(calls("instabox")).toContain(`rm --yes ${box}\n`);
});
