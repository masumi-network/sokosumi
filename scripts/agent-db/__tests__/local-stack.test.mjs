import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCRIPT = ".cursor/skills/verify-sokosumi/bin/local-stack";
const REFUSAL =
  "apply-baselines refused: the database is not empty. Use a new, empty database. For an agent database run pnpm db:down --force, then pnpm db:up.";
const SPLIT = ["shared", "mainnet", "preprod"];

/** Stand-ins for the commands `local-stack up` runs; each pnpm call is logged with the schema names it sees. */
const FAKES = {
  lsof: "exit 1\n",
  curl: "printf 200\n",
  node: 'echo "pglite ready"\nexec tail -f /dev/null\n',
  pnpm: `printf '%s\\t%s\\t%s\\t%s\\n' "$*" "\${DATABASE_SCHEMA_SHARED-}" "\${DATABASE_SCHEMA_MAINNET-}" "\${DATABASE_SCHEMA_PREPROD-}" >>"$FAKE_PNPM_LOG"
case "$*" in
  *prisma:apply-baselines*) if [ "$FAKE_REFUSE" = 1 ]; then echo "${REFUSAL}" >&2; exit 2; fi ;;
  *" dev"*) exec tail -f /dev/null ;;
esac
`,
};

async function stackUp(t, refuse) {
  const root = await mkdtemp(path.join(tmpdir(), "local-stack-"));
  const bin = path.join(root, "fake-bin");
  const state = path.join(
    root,
    ".cursor/verify-sokosumi-artifacts/state/local",
  );
  t.onTestFinished(async () => {
    for (const name of ["pglite", "core", "web"]) {
      const pid = Number(
        await readFile(path.join(state, `${name}.pid`), "utf8").catch(() => 0),
      );
      if (pid > 0) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  for (const dir of [
    bin,
    path.dirname(path.join(root, SCRIPT)),
    path.join(root, "node_modules"),
    path.join(root, "apps/core"),
    path.join(root, "apps/web"),
    path.join(root, "cache/verify-sokosumi/pglite"),
  ])
    await mkdir(dir, { recursive: true });
  await copyFile(path.join(ROOT, SCRIPT), path.join(root, SCRIPT));
  for (const file of [
    "apps/core/.env",
    "apps/web/.env",
    "cache/verify-sokosumi/pglite/pg-single-connection.cjs",
  ])
    await writeFile(path.join(root, file), "");
  for (const [name, body] of Object.entries(FAKES)) {
    await writeFile(path.join(bin, name), `#!/usr/bin/env bash\n${body}`);
    await chmod(path.join(bin, name), 0o755);
  }
  const log = path.join(root, "pnpm.log");
  await writeFile(log, "");
  const result = await new Promise((resolve) =>
    execFile(
      "bash",
      [path.join(root, SCRIPT), "up"],
      {
        cwd: root,
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: root,
          XDG_CACHE_HOME: path.join(root, "cache"),
          FAKE_PNPM_LOG: log,
          FAKE_REFUSE: refuse ? "1" : "0",
          VERIFY_LOCAL_WEB_PORT: "41001",
          VERIFY_LOCAL_CORE_PORT: "41002",
          VERIFY_LOCAL_PG_PORT: "41003",
        },
      },
      (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, stderr }),
    ),
  );
  const calls = (await readFile(log, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [args, ...names] = line.split("\t");
      return { args, names };
    });
  return { ...result, calls, state };
}

describe("local-stack up", () => {
  it("builds the empty database through the apply-baselines package script and hands the split names to the entry, the seed and Core", async (t) => {
    const { code, stderr, calls } = await stackUp(t, false);
    assert.equal(code, 0, stderr);
    for (const pattern of [
      /^--filter @sokosumi\/database prisma:apply-baselines postgresql:\/\/[^@]+@127\.0\.0\.1:41003\//,
      /^agent-db:seed-auth --local-only$/,
      /^--filter @sokosumi\/core dev$/,
    ]) {
      const call = calls.find(({ args }) => pattern.test(args));
      assert.ok(call, `no pnpm call matches ${pattern}`);
      assert.deepEqual(call.names, SPLIT, call.args);
    }
    assert.equal(
      calls.some(({ args }) => args.includes("prisma:migrate")),
      false,
    );
  });

  it("stops at the entry's refusal with the way to start fresh, before the seed or Core", async (t) => {
    const { code, stderr, calls, state } = await stackUp(t, true);
    assert.notEqual(code, 0);
    assert.match(stderr, new RegExp(REFUSAL.replaceAll(".", "\\.")));
    assert.match(
      stderr,
      /To start fresh: local-stack down, then local-stack up\./,
    );
    assert.equal(
      calls.some(({ args }) => /seed-auth| dev$/.test(args)),
      false,
    );
    for (const name of ["core", "web"])
      await assert.rejects(readFile(path.join(state, `${name}.pid`)));
  });
});
