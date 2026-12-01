import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { AuthManager } from "../../src/auth/auth-manager.js";
import { refreshInstalledSkills } from "../../src/cli/commands/skills.js";
import {
  afterCommand,
  backgroundCheck,
  compareVersions,
  detectInstallMethod,
  getCliUpdate,
  runConfigCommand,
  runUpdateCommand,
  runVersionCommand,
  type UpdateContext,
} from "../../src/cli/commands/update.js";
import { parseArgv, runCli } from "../../src/cli/index.js";

const NPM_PATH =
  "/usr/local/lib/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js";
const DAY = 24 * 60 * 60 * 1000;

interface Harness {
  ctx: UpdateContext;
  fetches: string[];
  runs: string[][];
  spawned: boolean[];
}

function harness(
  overrides: Partial<UpdateContext> & { latest?: string | null } = {},
): Harness {
  const { latest = "2.1.0", ...rest } = overrides;
  const fetches: string[] = [];
  const runs: string[][] = [];
  const spawned: boolean[] = [];
  const homeDir = realpathSync(mkdtempSync(join(tmpdir(), "sokosumi-update-")));
  const ctx: UpdateContext = {
    env: {},
    homeDir,
    cwd: homeDir,
    current: "2.0.0",
    entry: "/usr/local/bin/sokosumi",
    modulePath: NPM_PATH,
    now: () => 10 * DAY,
    timeoutMs: 50,
    getJson: async (url) => {
      fetches.push(url);
      if (latest === null) throw new Error("getaddrinfo ENOTFOUND");
      return { latest };
    },
    run: (command, args) => {
      runs.push([command, ...args]);
      return { status: 0, stdout: "" };
    },
    spawnBackground: (autoInstall) => spawned.push(autoInstall),
    ask: async () => false,
    download: async (url) => {
      throw new Error(`unexpected download: ${url}`);
    },
    ...rest,
  };
  return { ctx, fetches, runs, spawned };
}

function writeCache(ctx: UpdateContext, state: object): void {
  mkdirSync(join(ctx.homeDir, ".sokosumi"), { recursive: true });
  writeFileSync(
    join(ctx.homeDir, ".sokosumi", "update-check.json"),
    JSON.stringify(state),
  );
}

function output(): { lines: string[]; write: (value: string) => boolean } {
  const lines: string[] = [];
  return { lines, write: (value) => lines.push(value) > 0 };
}

function writeSkill(dir: string, name: string, description: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: "${description}"\n---\n`,
  );
}

test("compares versions: newer, same, older and prereleases", () => {
  assert.equal(compareVersions("2.1.0", "2.0.0"), 1);
  assert.equal(compareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(compareVersions("1.9.9", "2.0.0"), -1);
  assert.equal(compareVersions("2.0.10", "2.0.9"), 1);
  assert.equal(compareVersions("2.1.0-beta.1", "2.1.0"), -1);
  assert.equal(compareVersions("2.1.0-beta.10", "2.1.0-beta.9"), 1);
  assert.equal(compareVersions("not-a-version", "2.0.0"), 0);
});

test("reports a newer release and caches it for a day", async () => {
  const { ctx, fetches } = harness();
  assert.deepEqual(await getCliUpdate(ctx), {
    current: "2.0.0",
    latest: "2.1.0",
    command: "sokosumi update",
  });
  assert.deepEqual(fetches, [
    "https://registry.npmjs.org/-/package/@masumi_network/sokosumi/dist-tags",
  ]);
  // Cache hit: no second request the same day.
  assert.equal((await getCliUpdate(ctx))?.latest, "2.1.0");
  assert.equal(fetches.length, 1);
});

test("reports nothing for the same or an older release", async () => {
  assert.equal(await getCliUpdate(harness({ latest: "2.0.0" }).ctx), null);
  assert.equal(await getCliUpdate(harness({ latest: "1.9.0" }).ctx), null);
});

test("checks again once the cache is a day old", async () => {
  const { ctx, fetches } = harness({ latest: "2.2.0" });
  writeCache(ctx, { checkedAt: 9 * DAY - 1, latest: "2.1.0" });
  assert.equal((await getCliUpdate(ctx))?.latest, "2.2.0");
  assert.equal(fetches.length, 1);
});

test("a slow registry times out without failing", async () => {
  const { ctx } = harness({
    timeoutMs: 20,
    getJson: (_url, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  });
  const started = Date.now();
  assert.equal(await getCliUpdate(ctx), null);
  assert.ok(Date.now() - started < 1000);
});

test("an offline registry returns nothing and keeps the cached release", async () => {
  const { ctx } = harness({ latest: null });
  writeCache(ctx, { checkedAt: 0, latest: "2.1.0" });
  assert.equal((await getCliUpdate(ctx))?.latest, "2.1.0");
  assert.equal(await getCliUpdate(harness({ latest: null }).ctx), null);
});

test("no check runs in CI or with SOKOSUMI_NO_UPDATE_CHECK=1", async () => {
  for (const env of [{ CI: "1" }, { SOKOSUMI_NO_UPDATE_CHECK: "1" }]) {
    const { ctx, fetches, spawned } = harness({ env });
    assert.equal(await getCliUpdate(ctx), null);
    await afterCommand(ctx, {
      json: false,
      runtime: false,
      isTTY: true,
      stderr: output(),
    });
    assert.equal(fetches.length, 0);
    assert.equal(spawned.length, 0);
  }
});

test("after a command, a stale cache starts one background check", async () => {
  const { ctx, spawned, fetches } = harness();
  const stderr = output();
  await afterCommand(ctx, { json: false, runtime: false, isTTY: true, stderr });
  assert.deepEqual(spawned, [true]);
  assert.equal(fetches.length, 0, "the command never waits for the registry");
  await afterCommand(ctx, { json: false, runtime: false, isTTY: true, stderr });
  assert.equal(spawned.length, 1, "at most once a day");
});

test("a TTY shows the one-line notice on stderr once a day", async () => {
  const { ctx } = harness();
  writeCache(ctx, { checkedAt: ctx.now(), latest: "2.1.0" });
  const stderr = output();
  const io = { json: false, runtime: false, isTTY: true, stderr };
  await afterCommand(ctx, io);
  await afterCommand(ctx, io);
  assert.deepEqual(stderr.lines, [
    "Sokosumi CLI 2.1.0 is out (you have 2.0.0). Run: sokosumi update\n",
  ]);
  await afterCommand({ ...ctx, now: () => ctx.now() + DAY }, io);
  assert.equal(stderr.lines.length, 2);
});

test("JSON mode and non-TTY runs write nothing", async () => {
  for (const io of [
    { json: true, isTTY: true },
    { json: false, isTTY: false },
  ]) {
    const { ctx } = harness();
    writeCache(ctx, { checkedAt: ctx.now(), latest: "2.1.0" });
    const stderr = output();
    await afterCommand(ctx, { ...io, runtime: false, stderr });
    assert.deepEqual(stderr.lines, []);
  }
});

test("JSON and runtime commands never auto-install", async () => {
  for (const io of [
    { json: true, runtime: false },
    { json: false, runtime: true },
  ]) {
    const { ctx, spawned } = harness();
    await afterCommand(ctx, { ...io, isTTY: false, stderr: output() });
    assert.deepEqual(spawned, [false]);
  }
});

test("with auto-update on, a major release asks first", async () => {
  const questions: string[] = [];
  const { ctx, runs } = harness({
    env: { SOKOSUMI_AUTO_UPDATE: "1" },
    ask: async (question) => {
      questions.push(question);
      return false;
    },
  });
  writeCache(ctx, { checkedAt: ctx.now(), latest: "3.0.0" });
  const stderr = output();
  await afterCommand(ctx, { json: false, runtime: false, isTTY: true, stderr });
  assert.equal(questions.length, 1);
  assert.match(questions[0], /3\.0\.0 is a major release/);
  assert.deepEqual(runs, []);

  const yes = harness({
    env: { SOKOSUMI_AUTO_UPDATE: "1" },
    ask: async () => true,
  });
  writeCache(yes.ctx, { checkedAt: yes.ctx.now(), latest: "3.0.0" });
  await afterCommand(yes.ctx, {
    json: false,
    runtime: false,
    isTTY: true,
    stderr: output(),
  });
  assert.deepEqual(yes.runs[0], [
    "npm",
    "install",
    "-g",
    "@masumi_network/sokosumi@3.0.0",
  ]);
});

test("the background check installs a patch release when auto-update is on", async () => {
  const { ctx, runs } = harness({
    latest: "2.0.1",
    env: { SOKOSUMI_AUTO_UPDATE: "1" },
  });
  await backgroundCheck(ctx, true);
  assert.deepEqual(runs[0], [
    "npm",
    "install",
    "-g",
    "@masumi_network/sokosumi@2.0.1",
  ]);
  const cache = JSON.parse(
    readFileSync(join(ctx.homeDir, ".sokosumi", "update-check.json"), "utf8"),
  );
  assert.equal(cache.latest, "2.0.1");
});

test("the background check never installs a major release, or when auto-update is off", async () => {
  for (const options of [
    { latest: "3.0.0", env: { SOKOSUMI_AUTO_UPDATE: "1" }, auto: true },
    { latest: "2.0.1", env: {}, auto: true },
    { latest: "2.0.1", env: { SOKOSUMI_AUTO_UPDATE: "1" }, auto: false },
  ]) {
    const { ctx, runs } = harness(options);
    await backgroundCheck(ctx, options.auto);
    assert.deepEqual(runs, []);
  }
});

test("detects the install method from the CLI's own path", () => {
  const cases: [string, string | null][] = [
    [NPM_PATH, "npm"],
    [
      "/Users/a/.nvm/versions/node/v26.0.0/lib/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
      "npm",
    ],
    [
      "C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@masumi_network\\sokosumi\\dist\\src\\cli\\commands\\update.js",
      "npm",
    ],
    [
      "/Users/a/Library/pnpm/global/5/.pnpm/@masumi_network+sokosumi@2.0.0/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
      "pnpm",
    ],
    [
      "/Users/a/.bun/install/global/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
      "bun",
    ],
    [
      "/Users/a/.volta/tools/image/packages/@masumi_network/sokosumi/lib/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
      "volta",
    ],
    [
      "/Users/a/.npm/_npx/abc/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
      null,
    ],
    ["/Users/a/code/sokosumi/apps/cli/dist/src/cli/commands/update.js", null],
  ];
  for (const [path, method] of cases) {
    assert.equal(detectInstallMethod(path), method, path);
  }
});

test("update --check reports and installs nothing", async () => {
  const { ctx, runs } = harness();
  const stdout = output();
  await runUpdateCommand(ctx, { stdout, json: true, check: true });
  assert.deepEqual(JSON.parse(stdout.lines.join("")), {
    current: "2.0.0",
    latest: "2.1.0",
    updateAvailable: true,
    command: "npm install -g @masumi_network/sokosumi@2.1.0",
  });
  assert.deepEqual(runs, []);
});

test("update --check asks the registry even in CI", async () => {
  const { ctx, fetches } = harness({ env: { CI: "1" } });
  await runUpdateCommand(ctx, { stdout: output(), json: true, check: true });
  assert.equal(fetches.length, 1);
});

test("update installs with the detected package manager, never sudo", async () => {
  const pnpm = harness({
    modulePath:
      "/Users/a/Library/pnpm/global/5/.pnpm/x/node_modules/@masumi_network/sokosumi/dist/src/cli/commands/update.js",
  });
  await runUpdateCommand(pnpm.ctx, { stdout: output(), json: true });
  assert.deepEqual(pnpm.runs[0], [
    "pnpm",
    "add",
    "-g",
    "@masumi_network/sokosumi@2.1.0",
  ]);
  assert.ok(pnpm.runs.flat().every((part) => part !== "sudo"));
});

test("update --version pins a release", async () => {
  const { ctx, runs, fetches } = harness();
  const stdout = output();
  await runUpdateCommand(ctx, { stdout, json: true, version: "2.0.5" });
  assert.deepEqual(runs[0], [
    "npm",
    "install",
    "-g",
    "@masumi_network/sokosumi@2.0.5",
  ]);
  assert.equal(fetches.length, 0);
  await assert.rejects(
    runUpdateCommand(ctx, { stdout, json: true, version: "latest; rm -rf /" }),
    /--version must be a release such as 2\.1\.0/,
  );
});

test("update prints the exact command when it can't tell the install method", async () => {
  const { ctx, runs } = harness({
    modulePath:
      "/Users/a/code/sokosumi/apps/cli/dist/src/cli/commands/update.js",
  });
  await assert.rejects(
    runUpdateCommand(ctx, { stdout: output(), json: false }),
    /Run: npm install -g @masumi_network\/sokosumi@2\.1\.0/,
  );
  assert.deepEqual(runs, []);
});

test("a failed install says so and points away from sudo", async () => {
  const { ctx } = harness({ run: () => ({ status: 243, stdout: "" }) });
  await assert.rejects(
    runUpdateCommand(ctx, { stdout: output(), json: false }),
    /npm install -g @masumi_network\/sokosumi@2\.1\.0 failed \(exit 243\)\. Don't use sudo/,
  );
});

test("update lists each Skill it updated, with its path", async () => {
  const { ctx } = harness();
  const bundled = join(ctx.homeDir, "pkg", "skills");
  writeSkill(join(bundled, "sokosumi"), "sokosumi", "Sokosumi v2");
  const installed = join(ctx.homeDir, ".agents", "skills", "sokosumi");
  writeSkill(installed, "sokosumi", "Sokosumi v1");
  ctx.run = (command, args) =>
    args.includes("skills")
      ? { status: 0, stdout: JSON.stringify({ skillsDir: bundled }) }
      : { status: 0, stdout: "" };
  const stdout = output();
  await runUpdateCommand(ctx, { stdout, json: true });
  const result = JSON.parse(stdout.lines.join(""));
  assert.deepEqual(result.skills, [
    { name: "sokosumi", path: join(bundled, "sokosumi") },
    { name: "sokosumi", path: installed },
  ]);
  assert.match(readFileSync(join(installed, "SKILL.md"), "utf8"), /v2/);
});

test("refreshes npx skills add copies once, and leaves other skills alone", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "sokosumi-skills-")));
  const bundled = join(home, "pkg", "skills");
  writeSkill(join(bundled, "sokosumi"), "sokosumi", "Sokosumi v2");
  mkdirSync(join(bundled, "sokosumi", "references"));
  writeFileSync(join(bundled, "sokosumi", "references", "new.md"), "new");
  writeSkill(join(bundled, "tasks"), "tasks", "Sokosumi Tasks v2");

  const canonical = join(home, ".agents", "skills", "sokosumi");
  writeSkill(canonical, "sokosumi", "Sokosumi v1");
  writeFileSync(join(canonical, "stale.md"), "old");
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  symlinkSync(canonical, join(home, ".claude", "skills", "sokosumi"));
  const otherTasks = join(home, ".claude", "skills", "tasks");
  writeSkill(otherTasks, "tasks", "Someone else's to-do helper");
  const checkout = join(home, "code", "sokosumi", "apps", "cli", "skills");
  writeSkill(join(checkout, "tasks"), "tasks", "Sokosumi Tasks dev");
  mkdirSync(join(home, ".codex", "skills"), { recursive: true });
  symlinkSync(join(checkout, "tasks"), join(home, ".codex", "skills", "tasks"));

  const updated = await refreshInstalledSkills(bundled, [home]);

  assert.deepEqual(updated, [{ name: "sokosumi", path: canonical }]);
  assert.match(readFileSync(join(canonical, "SKILL.md"), "utf8"), /v2/);
  assert.equal(
    readFileSync(join(canonical, "references", "new.md"), "utf8"),
    "new",
  );
  assert.throws(() => readFileSync(join(canonical, "stale.md")));
  assert.match(readFileSync(join(otherTasks, "SKILL.md"), "utf8"), /to-do/);
  assert.match(
    readFileSync(join(checkout, "tasks", "SKILL.md"), "utf8"),
    /dev/,
  );
});

test("version --json reports cliUpdate and the auto-update setting", async () => {
  const { ctx } = harness();
  const stdout = output();
  await runVersionCommand(ctx, { stdout, json: true });
  assert.deepEqual(JSON.parse(stdout.lines.join("")), {
    version: "2.0.0",
    autoUpdate: false,
    cliUpdate: {
      current: "2.0.0",
      latest: "2.1.0",
      command: "sokosumi update",
    },
  });

  const current = harness({ latest: "2.0.0" });
  const quiet = output();
  await runVersionCommand(current.ctx, { stdout: quiet, json: true });
  assert.deepEqual(JSON.parse(quiet.lines.join("")), {
    version: "2.0.0",
    autoUpdate: false,
  });
});

test("config set auto-update writes the CLI config and keeps other keys", async () => {
  const { ctx } = harness();
  writeCache(ctx, {});
  const configPath = join(ctx.homeDir, ".sokosumi", "config.json");
  writeFileSync(configPath, JSON.stringify({ apiUrl: "https://example.com" }));
  const stdout = output();
  await runConfigCommand(ctx, {
    args: ["set", "auto-update", "on"],
    stdout,
    json: false,
  });
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), {
    apiUrl: "https://example.com",
    autoUpdate: true,
  });
  assert.equal(stdout.lines.join(""), "Auto-update is on.\n");
  const version = output();
  await runVersionCommand(ctx, { stdout: version, json: true });
  assert.equal(JSON.parse(version.lines.join("")).autoUpdate, true);

  await runConfigCommand(ctx, {
    args: ["set", "auto-update", "off"],
    stdout,
    json: false,
  });
  assert.equal(JSON.parse(readFileSync(configPath, "utf8")).autoUpdate, false);
  await assert.rejects(
    runConfigCommand(ctx, {
      args: ["set", "auto-update", "maybe"],
      stdout,
      json: false,
    }),
    /Usage: sokosumi config set auto-update on\|off/,
  );
});

test("update --version takes a value; --version elsewhere prints this release", () => {
  assert.deepEqual(parseArgv(["update", "--version", "2.0.5"]).options, {
    "pin-version": "2.0.5",
  });
  assert.deepEqual(
    parseArgv(["update", "--version=2.0.5", "--check"]).options,
    {
      "pin-version": "2.0.5",
      check: true,
    },
  );
  assert.deepEqual(parseArgv(["--version", "update"]).options, {
    version: true,
  });
});

test("runCli routes update, version and config without signing in", async () => {
  const { ctx, runs } = harness();
  const stdout = output();
  await runCli(["update", "--version", "2.0.5", "--json"], {
    env: {},
    update: ctx,
    stdout,
  });
  assert.deepEqual(runs[0], [
    "npm",
    "install",
    "-g",
    "@masumi_network/sokosumi@2.0.5",
  ]);
  const version = output();
  await runCli(["version", "--json"], {
    env: {},
    update: ctx,
    stdout: version,
  });
  assert.equal(JSON.parse(version.lines.join("")).cliUpdate.latest, "2.1.0");
  await assert.rejects(
    runCli(["version", "extra"], { env: {}, update: ctx, stdout: output() }),
    /Unexpected argument: extra/,
  );
});

test("auth whoami --json adds cliUpdate when a newer release is out", async () => {
  const { ctx } = harness();
  const stdout = output();
  await runCli(["auth", "whoami", "--json"], {
    env: { SOKOSUMI_AUTH_TOKEN: "test-token" },
    update: ctx,
    authManager: new AuthManager({
      credentialStore: { read: () => null, write: () => {}, clear: () => {} },
      apiKeyStore: { read: () => null, write: () => {}, clear: () => {} },
    }),
    coreClient: {
      get: async <T>() =>
        ({
          data: { id: "u1", email: "dev@example.test", role: "user" },
        }) as T,
      post: async () => {
        throw new Error("whoami must not write");
      },
      put: async () => {
        throw new Error("Unexpected PUT");
      },
      delete: async () => {
        throw new Error("Unexpected DELETE");
      },
      patch: async () => {
        throw new Error("whoami must not write");
      },
    },
    stdout,
  });
  assert.equal(stdout.lines.length, 1);
  assert.deepEqual(JSON.parse(stdout.lines[0]).cliUpdate, {
    current: "2.0.0",
    latest: "2.1.0",
    command: "sokosumi update",
  });
});

test("update never downgrades: on the latest or a newer release it only refreshes Skills", async () => {
  for (const latest of ["2.0.0", "1.9.0"]) {
    const { ctx, runs } = harness({ latest });
    const stdout = output();
    await runUpdateCommand(ctx, { stdout, json: true });
    const result = JSON.parse(stdout.lines.join(""));
    assert.equal(result.upToDate, true);
    assert.equal(result.version, "2.0.0");
    assert.ok(result.skills.length > 0);
    assert.ok(runs.every(([command]) => command === process.execPath));
  }
});

test("a package manager missing from PATH says so", async () => {
  const { ctx } = harness({ run: () => ({ status: null, stdout: "" }) });
  await assert.rejects(
    runUpdateCommand(ctx, { stdout: output(), json: false }),
    /npm install -g @masumi_network\/sokosumi@2\.1\.0 could not run\. Is npm on PATH\?/,
  );
});

test("a failed install after the major prompt is reported on stderr", async () => {
  const { ctx } = harness({
    env: { SOKOSUMI_AUTO_UPDATE: "1" },
    ask: async () => true,
    run: () => ({ status: 243, stdout: "" }),
  });
  writeCache(ctx, { checkedAt: ctx.now(), latest: "3.0.0" });
  const stderr = output();
  await afterCommand(ctx, { json: false, runtime: false, isTTY: true, stderr });
  assert.match(stderr.lines.join(""), /failed \(exit 243\)/);
});

test("no background check is started when the cache can't be written", async () => {
  const { ctx, spawned } = harness();
  writeFileSync(join(ctx.homeDir, "file"), "");
  await afterCommand(
    { ...ctx, homeDir: join(ctx.homeDir, "file") },
    { json: false, runtime: false, isTTY: true, stderr: output() },
  );
  assert.deepEqual(spawned, []);
});

test("config set refuses to overwrite a config file it can't parse", async () => {
  const { ctx } = harness();
  writeCache(ctx, {});
  const configPath = join(ctx.homeDir, ".sokosumi", "config.json");
  writeFileSync(configPath, '{"apiUrl": "https://example.com",}');
  await assert.rejects(
    runConfigCommand(ctx, {
      args: ["set", "auto-update", "on"],
      stdout: output(),
    }),
    /Could not parse CLI config file/,
  );
  assert.equal(
    readFileSync(configPath, "utf8"),
    '{"apiUrl": "https://example.com",}',
  );
});

test("a runtime command never stops for the major-release prompt", async () => {
  const questions: string[] = [];
  const { ctx, runs } = harness({
    env: { SOKOSUMI_AUTO_UPDATE: "1" },
    ask: async (question) => {
      questions.push(question);
      return true;
    },
  });
  writeCache(ctx, { checkedAt: ctx.now(), latest: "3.0.0" });
  const stderr = output();
  await afterCommand(ctx, { json: false, runtime: true, isTTY: true, stderr });
  assert.deepEqual(questions, []);
  assert.deepEqual(runs, []);
  assert.match(stderr.lines.join(""), /3\.0\.0 is out/);
});

// An install.sh install: npm's global folder with the channel marker in the package.
const RELEASES =
  "https://api.github.com/repos/masumi-network/sokosumi/releases?per_page=30";
const SUMS = [{ name: "masumi_network-sokosumi.tgz" }, { name: "SHA256SUMS" }];
const DOWNLOADS =
  "https://github.com/masumi-network/sokosumi/releases/download/cli-v2.2.0";
const TGZ = "masumi_network-sokosumi-2.2.0.tgz";

function githubHarness(
  options: {
    tarball?: string;
    releases?: unknown;
    overrides?: Partial<UpdateContext>;
  } = {},
) {
  const { tarball = "tarball 2.2.0", releases, overrides = {} } = options;
  const h = harness();
  const pkg = join(
    h.ctx.homeDir,
    "prefix/lib/node_modules/@masumi_network/sokosumi",
  );
  mkdirSync(join(pkg, "dist/src/cli/commands"), { recursive: true });
  writeFileSync(join(pkg, ".install-channel"), "github\n");
  const downloads: string[] = [];
  const installed: string[] = [];
  Object.assign(h.ctx, {
    modulePath: join(pkg, "dist/src/cli/commands/update.js"),
    getJson: async (url: string) => {
      h.fetches.push(url);
      return (
        releases ?? [
          {
            tag_name: "macos-v9.0.0",
            draft: false,
            prerelease: false,
            assets: SUMS,
          },
          {
            tag_name: "cli-v2.4.0",
            draft: true,
            prerelease: false,
            assets: SUMS,
          },
          {
            tag_name: "cli-v2.3.0-rc.1",
            draft: false,
            prerelease: true,
            assets: SUMS,
          },
          // Released, but CLI publish hasn't attached its files yet.
          {
            tag_name: "cli-v2.2.1",
            draft: false,
            prerelease: false,
            assets: [],
          },
          {
            tag_name: "cli-v2.1.0",
            draft: false,
            prerelease: false,
            assets: SUMS,
          },
          {
            tag_name: "cli-v2.2.0",
            draft: false,
            prerelease: false,
            assets: SUMS,
          },
        ]
      );
    },
    download: async (url: string) => {
      downloads.push(url);
      if (url === `${DOWNLOADS}/SHA256SUMS`) {
        const sum = createHash("sha256").update("tarball 2.2.0").digest("hex");
        return Buffer.from(`${sum}  ${TGZ}\n`);
      }
      if (url === `${DOWNLOADS}/${TGZ}`) return Buffer.from(tarball);
      throw new Error(`404 ${url}`);
    },
    run: (command: string, args: string[]) => {
      h.runs.push([command, ...args]);
      if (args[0] === "install") {
        installed.push(readFileSync(args.at(-1) ?? "", "utf8"));
        // npm replaces the package folder, marker included.
        rmSync(join(pkg, ".install-channel"));
      }
      return { status: 0, stdout: "" };
    },
    ...overrides,
  });
  return { ...h, pkg, downloads, installed };
}

test("an install.sh install checks GitHub's newest cli-v release with SHA256SUMS, not npm", async () => {
  const { ctx, fetches } = githubHarness();
  assert.deepEqual(await getCliUpdate(ctx), {
    current: "2.0.0",
    latest: "2.2.0",
    command: "sokosumi update",
  });
  assert.deepEqual(fetches, [RELEASES]);
});

test("update installs the GitHub tarball once it matches SHA256SUMS, and keeps the channel", async () => {
  const { ctx, runs, downloads, installed, pkg } = githubHarness();
  const stdout = output();
  await runUpdateCommand(ctx, { stdout, json: true });
  assert.deepEqual(downloads, [
    `${DOWNLOADS}/SHA256SUMS`,
    `${DOWNLOADS}/${TGZ}`,
  ]);
  const install = runs.find((run) => run[1] === "install") ?? [];
  assert.deepEqual(install.slice(0, 5), [
    "npm",
    "install",
    "-g",
    "--no-fund",
    "--no-audit",
  ]);
  assert.ok(install[5]?.endsWith(`/${TGZ}`));
  assert.deepEqual(installed, ["tarball 2.2.0"]);
  assert.ok(!existsSync(install[5] ?? ""), "the downloaded tarball is removed");
  assert.equal(readFileSync(join(pkg, ".install-channel"), "utf8"), "github\n");
  assert.ok(
    runs.flat().every((part) => !part.includes("@masumi_network/sokosumi@")),
  );
  assert.equal(JSON.parse(stdout.lines.join("")).version, "2.2.0");
});

test("a GitHub tarball that doesn't match SHA256SUMS installs nothing", async () => {
  const { ctx, runs } = githubHarness({ tarball: "tampered" });
  await assert.rejects(
    runUpdateCommand(ctx, { stdout: output(), json: false }),
    /doesn't match SHA256SUMS/,
  );
  assert.ok(runs.every((run) => run[1] !== "install"));
});

test("update --check on an install.sh install points at the installer", async () => {
  const { ctx } = githubHarness();
  const stdout = output();
  await runUpdateCommand(ctx, { stdout, json: true, check: true });
  assert.equal(
    JSON.parse(stdout.lines.join("")).command,
    "curl -fsSL https://www.sokosumi.com/cli/install.sh | SOKOSUMI_VERSION=2.2.0 sh",
  );
});

test("an install.sh install that can't reach GitHub says so", async () => {
  const { ctx, runs } = githubHarness({
    overrides: {
      getJson: async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      },
    },
  });
  await assert.rejects(
    runUpdateCommand(ctx, { stdout: output(), json: false }),
    /Could not reach GitHub releases\. Try again, or run: curl -fsSL https:\/\/www\.sokosumi\.com\/cli\/install\.sh \| sh/,
  );
  assert.deepEqual(runs, []);
});
