import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:https";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { CLI_VERSION } from "../metadata.js";
import type { CommandOutput } from "./command-helpers.js";
import { resolveSkillsDir } from "./skills.js";

const PACKAGE = "@masumi_network/sokosumi";
const REGISTRY_URL = `https://registry.npmjs.org/-/package/${PACKAGE}/dist-tags`;
const GITHUB_REPO = "masumi-network/sokosumi";
const RELEASES_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=30`;
const INSTALL_SH_URL = "https://www.sokosumi.com/cli/install.sh";
// install.sh writes this into the package folder. An npm registry install
// replaces the folder, so the marker can't outlive the channel that wrote it.
const CHANNEL_FILE = ".install-channel";
// GitHub's API refuses requests without one.
const HEADERS = { "user-agent": "sokosumi-cli", accept: "application/json" };
const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
// Folders `npx skills add` installs into, globally (home) or per project (cwd).
const SKILL_FOLDERS = [
  ".agents/skills",
  ".claude/skills",
  ".codex/skills",
  ".cursor/skills",
];

export type InstallMethod = "npm" | "pnpm" | "bun" | "volta";

const INSTALL_ARGS: Record<InstallMethod, string[]> = {
  npm: ["npm", "install", "-g"],
  pnpm: ["pnpm", "add", "-g"],
  bun: ["bun", "add", "-g"],
  volta: ["volta", "install"],
};

export interface CliUpdate {
  current: string;
  latest: string;
  command: "sokosumi update";
}

interface UpdateState {
  checkedAt?: number;
  latest?: string;
  notifiedAt?: number;
}

export interface UpdateContext {
  env: Record<string, string | undefined>;
  homeDir: string;
  cwd: string;
  current: string;
  /** The script the person ran (process.argv[1]); after an install it runs the new release. */
  entry: string;
  /** This module's real path, which shows how the package was installed. */
  modulePath: string;
  now: () => number;
  timeoutMs: number;
  /** GETs a JSON body. Node's fetch would keep an unreachable host's socket open for 10s after the abort. */
  getJson: (url: string, signal: AbortSignal) => Promise<unknown>;
  /** GETs a file, following redirects (GitHub release assets). */
  download: (url: string, signal: AbortSignal) => Promise<Buffer>;
  run: (
    command: string,
    args: string[],
  ) => { status: number | null; stdout: string };
  spawnBackground: (autoInstall: boolean) => void;
  ask: (question: string) => Promise<boolean>;
}

export function defaultUpdateContext(
  env: Record<string, string | undefined> = process.env,
  entry: string = process.argv[1] ?? "",
): UpdateContext {
  return {
    env,
    homeDir: homedir(),
    cwd: process.cwd(),
    current: CLI_VERSION,
    entry,
    modulePath: fileURLToPath(import.meta.url),
    now: Date.now,
    timeoutMs: 1500,
    getJson: (url, signal) =>
      new Promise((resolve, reject) => {
        get(url, { signal, headers: HEADERS }, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            body += chunk;
          });
          response.on("end", () => {
            try {
              resolve(response.statusCode === 200 ? JSON.parse(body) : null);
            } catch (error) {
              reject(error);
            }
          });
          response.on("error", reject);
        }).on("error", reject);
      }),
    download: async (url, signal) => {
      const response = await fetch(url, { signal, headers: HEADERS });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
    run: (command, args) => {
      // Installer output goes to stderr so --json keeps stdout to one document.
      const result = spawnSync(command, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
        // npm, pnpm and bun are .cmd shims on Windows; node itself needs no shell.
        shell: process.platform === "win32" && command !== process.execPath,
      });
      const stdout = result.stdout ?? "";
      if (command !== process.execPath) process.stderr.write(stdout);
      return { status: result.status, stdout };
    },
    spawnBackground: (autoInstall) => {
      // Values go in as argv, never into the code string.
      spawn(
        process.execPath,
        [
          "-e",
          "const [url, entry, auto] = process.argv.slice(1); import(url).then((m) => m.backgroundCheck(m.defaultUpdateContext(process.env, entry), auto === 'true')).catch(() => {});",
          import.meta.url,
          entry,
          String(autoInstall),
        ],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        },
      ).unref();
    },
    ask: async (question) => {
      if (!process.stdin.isTTY) return false;
      const prompt = createInterface({
        input: process.stdin,
        output: process.stderr,
      });
      try {
        return /^y(es)?$/i.test((await prompt.question(question)).trim());
      } finally {
        prompt.close();
      }
    },
  };
}

export function compareVersions(a: string, b: string): number {
  const left = RELEASE.exec(a);
  const right = RELEASE.exec(b);
  if (!left || !right) return 0;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(left[index]) - Number(right[index]);
    if (diff !== 0) return Math.sign(diff);
  }
  if (left[4] === right[4]) return 0;
  if (left[4] === undefined) return 1;
  if (right[4] === undefined) return -1;
  return Math.sign(left[4].localeCompare(right[4], "en", { numeric: true }));
}

function major(version: string): number {
  return Number(RELEASE.exec(version)?.[1] ?? Number.NaN);
}

function isOn(value: string | undefined): boolean {
  return value !== undefined && /^(1|true|on|yes)$/i.test(value.trim());
}

function checksDisabled(env: UpdateContext["env"]): boolean {
  return isOn(env.CI) || isOn(env.SOKOSUMI_NO_UPDATE_CHECK);
}

/** Reads a JSON object; `strict` throws instead of returning {} on a bad file. */
function readJson(path: string, strict = false): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Handled below.
  }
  if (strict) throw new Error(`Could not parse CLI config file: ${path}`);
  return {};
}

function writeJson(path: string, value: object): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const statePath = (ctx: UpdateContext) =>
  join(ctx.homeDir, ".sokosumi", "update-check.json");
const configPath = (ctx: UpdateContext) =>
  join(ctx.homeDir, ".sokosumi", "config.json");

function readState(ctx: UpdateContext): UpdateState {
  const raw = readJson(statePath(ctx));
  return {
    ...(typeof raw.checkedAt === "number" ? { checkedAt: raw.checkedAt } : {}),
    ...(typeof raw.latest === "string" && RELEASE.test(raw.latest)
      ? { latest: raw.latest }
      : {}),
    ...(typeof raw.notifiedAt === "number"
      ? { notifiedAt: raw.notifiedAt }
      : {}),
  };
}

/** Returns false when the cache can't be written, e.g. a read-only home. */
function writeState(ctx: UpdateContext, state: UpdateState): boolean {
  try {
    writeJson(statePath(ctx), state);
    return true;
  } catch {
    return false;
  }
}

function autoUpdateOn(ctx: UpdateContext): boolean {
  if (ctx.env.SOKOSUMI_AUTO_UPDATE !== undefined)
    return isOn(ctx.env.SOKOSUMI_AUTO_UPDATE);
  return readJson(configPath(ctx)).autoUpdate === true;
}

const isFresh = (ctx: UpdateContext, at: number | undefined) =>
  at !== undefined && ctx.now() - at < DAY_MS;

/** The installed package's folder, from this module's path. */
function packageRoot(modulePath: string): string | null {
  const at = modulePath
    .replaceAll("\\", "/")
    .lastIndexOf(`/node_modules/${PACKAGE}/`);
  return at < 0
    ? null
    : modulePath.slice(0, at + `/node_modules/${PACKAGE}`.length);
}

/** Installed by install.sh from a GitHub release, so it updates from there. */
function fromGitHub(ctx: UpdateContext): boolean {
  const root = packageRoot(ctx.modulePath);
  try {
    return (
      root !== null &&
      readFileSync(join(root, CHANNEL_FILE), "utf8").trim() === "github"
    );
  } catch {
    return false;
  }
}

/**
 * The highest published `cli-v` release in a GitHub releases list that has
 * its SHA256SUMS: CLI publish attaches it minutes after the release exists.
 */
function newestCliRelease(body: unknown): string | null {
  let newest: string | null = null;
  for (const release of Array.isArray(body) ? body : []) {
    const { tag_name, draft, prerelease, assets } = (release ?? {}) as Record<
      string,
      unknown
    >;
    if (draft || prerelease || typeof tag_name !== "string") continue;
    if (
      !Array.isArray(assets) ||
      !assets.some((asset) => asset?.name === "SHA256SUMS")
    )
      continue;
    const version = tag_name.startsWith("cli-v") ? tag_name.slice(5) : "";
    if (
      RELEASE.test(version) &&
      (!newest || compareVersions(version, newest) > 0)
    )
      newest = version;
  }
  return newest;
}

/** The newest release on this install's channel: npm `latest`, or GitHub. */
async function fetchLatest(ctx: UpdateContext): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(ctx.timeoutMs);
    if (fromGitHub(ctx))
      return newestCliRelease(await ctx.getJson(RELEASES_URL, signal));
    const body = (await ctx.getJson(REGISTRY_URL, signal)) as {
      latest?: unknown;
    } | null;
    return typeof body?.latest === "string" && RELEASE.test(body.latest)
      ? body.latest
      : null;
  } catch {
    return null;
  }
}

/** Fetches the newest release (or reads today's cache) and writes it back. */
async function checkLatest(ctx: UpdateContext): Promise<string | undefined> {
  const state = readState(ctx);
  if (isFresh(ctx, state.checkedAt)) return state.latest;
  const latest = (await fetchLatest(ctx)) ?? state.latest;
  writeState(ctx, {
    ...readState(ctx),
    checkedAt: ctx.now(),
    ...(latest ? { latest } : {}),
  });
  return latest;
}

function toUpdate(ctx: UpdateContext, latest?: string): CliUpdate | null {
  return latest && compareVersions(latest, ctx.current) > 0
    ? { current: ctx.current, latest, command: "sokosumi update" }
    : null;
}

/** The `cliUpdate` field for `version --json` and `auth whoami --json`. */
export async function getCliUpdate(
  ctx: UpdateContext,
): Promise<CliUpdate | null> {
  if (checksDisabled(ctx.env)) return null;
  return toUpdate(ctx, await checkLatest(ctx));
}

export function detectInstallMethod(modulePath: string): InstallMethod | null {
  const path = modulePath.replaceAll("\\", "/");
  if (!path.includes(`/node_modules/${PACKAGE}/`)) return null;
  if (path.includes("/.volta/")) return "volta";
  if (path.includes("/.bun/")) return "bun";
  if (path.includes("/pnpm/")) return "pnpm";
  if (/\/(lib|npm)\/node_modules\/@masumi_network\/sokosumi\//.test(path))
    return "npm";
  return null;
}

function installArgs(ctx: UpdateContext, version: string) {
  const method = detectInstallMethod(ctx.modulePath);
  const args = [...INSTALL_ARGS[method ?? "npm"], `${PACKAGE}@${version}`];
  return { method, args, command: args.join(" ") };
}

/** What a person runs to install `version` (or the newest) by hand. */
function manualCommand(ctx: UpdateContext, version?: string): string {
  if (fromGitHub(ctx))
    return `curl -fsSL ${INSTALL_SH_URL} | ${version ? `SOKOSUMI_VERSION=${version} ` : ""}sh`;
  return installArgs(ctx, version ?? "latest").command;
}

function isSokosumiSkill(dir: string, name: string): boolean {
  try {
    const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(skill)?.[1] ?? "";
    return (
      new RegExp(`^name:\\s*${name}\\s*$`, "m").test(frontmatter) &&
      /^description:.*Sokosumi/m.test(frontmatter)
    );
  } catch {
    return false;
  }
}

export interface UpdatedSkill {
  name: string;
  path: string;
}

/**
 * Replaces each copy of a bundled Skill that `npx skills add` installed under
 * `bases` with the bundled one. Symlinked copies are updated once, at their
 * target. A same-named Skill from elsewhere and a source checkout stay as is.
 */
export async function refreshInstalledSkills(
  bundledDir: string,
  bases: string[],
): Promise<UpdatedSkill[]> {
  const names = readdirSync(bundledDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(bundledDir, name, "SKILL.md")));
  const seen = new Set(
    names.map((name) => realpathSync(join(bundledDir, name))),
  );
  const updated: UpdatedSkill[] = [];
  for (const base of bases) {
    for (const folder of SKILL_FOLDERS) {
      for (const name of names) {
        const candidate = join(base, folder, name);
        if (!isSokosumiSkill(candidate, name)) continue;
        const path = realpathSync(candidate);
        if (seen.has(path)) continue;
        seen.add(path);
        if (path.replaceAll("\\", "/").includes("/apps/cli/skills/")) continue;
        rmSync(path, { recursive: true, force: true });
        cpSync(join(bundledDir, name), path, { recursive: true });
        updated.push({ name, path });
      }
    }
  }
  return updated;
}

/** The new release's bundled Skills: ask it, since a pnpm install moves them. */
async function bundledSkillsDir(ctx: UpdateContext): Promise<string> {
  const result = ctx.run(process.execPath, [
    ctx.entry,
    "skills",
    "path",
    "--json",
  ]);
  try {
    const { skillsDir } = JSON.parse(result.stdout) as { skillsDir?: unknown };
    if (typeof skillsDir === "string" && existsSync(skillsDir))
      return skillsDir;
  } catch {
    // Fall back to this release's copy.
  }
  return resolveSkillsDir();
}

function runInstaller(ctx: UpdateContext, args: string[]): string {
  const command = args.join(" ");
  const result = ctx.run(args[0], args.slice(1));
  if (result.status === null) {
    throw new Error(`${command} could not run. Is ${args[0]} on PATH?`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} failed (exit ${result.status}). Don't use sudo: if npm can't write its global folder, see https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally`,
    );
  }
  return command;
}

/**
 * The install.sh channel: download the release tarball, check it against the
 * release's SHA256SUMS, install it with npm, and write the marker back.
 */
async function installFromGitHub(
  ctx: UpdateContext,
  version: string,
): Promise<string> {
  const tag = `cli-v${version}`;
  const base = `https://github.com/${GITHUB_REPO}/releases/download/${tag}`;
  const signal = AbortSignal.timeout(120_000);
  const sums = (await ctx.download(`${base}/SHA256SUMS`, signal)).toString(
    "utf8",
  );
  const [, sum, file] =
    /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+\.tgz)$/m.exec(sums) ?? [];
  if (!sum || !file) throw new Error(`SHA256SUMS on ${tag} lists no tarball.`);
  const tarball = await ctx.download(`${base}/${file}`, signal);
  if (createHash("sha256").update(tarball).digest("hex") !== sum) {
    throw new Error(
      `${file} doesn't match SHA256SUMS on ${tag}. Nothing was installed.`,
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "sokosumi-update-"));
  try {
    writeFileSync(join(dir, file), tarball);
    const command = runInstaller(ctx, [
      "npm",
      "install",
      "-g",
      "--no-fund",
      "--no-audit",
      join(dir, file),
    ]);
    const root = packageRoot(ctx.modulePath);
    if (root) writeFileSync(join(root, CHANNEL_FILE), "github\n");
    return command;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function installRelease(ctx: UpdateContext, version: string) {
  if (fromGitHub(ctx)) {
    const command = await installFromGitHub(ctx, version);
    return {
      method: "github" as const,
      command,
      skills: await refreshSkills(ctx),
    };
  }
  const { method, args, command } = installArgs(ctx, version);
  if (!method) {
    throw new Error(
      `Could not tell how the Sokosumi CLI was installed. Run: ${command}`,
    );
  }
  runInstaller(ctx, args);
  return { method, command, skills: await refreshSkills(ctx) };
}

/** Lists the bundled Skills and replaces stale `npx skills add` copies. */
async function refreshSkills(ctx: UpdateContext): Promise<UpdatedSkill[]> {
  const bundled = await bundledSkillsDir(ctx);
  return [
    ...readdirSync(bundled, { withFileTypes: true })
      .filter((entry) => existsSync(join(bundled, entry.name, "SKILL.md")))
      .map((entry) => ({ name: entry.name, path: join(bundled, entry.name) })),
    ...(await refreshInstalledSkills(bundled, [ctx.homeDir, ctx.cwd])),
  ];
}

/** Runs in a detached process after a command: check for a release, maybe auto-install. */
export async function backgroundCheck(
  ctx: UpdateContext,
  autoInstall: boolean,
): Promise<void> {
  const latest = await fetchLatest(ctx);
  writeState(ctx, {
    ...readState(ctx),
    checkedAt: ctx.now(),
    ...(latest ? { latest } : {}),
  });
  if (!autoInstall || !latest || !autoUpdateOn(ctx)) return;
  if (compareVersions(latest, ctx.current) <= 0) return;
  if (major(latest) !== major(ctx.current)) return;
  await installRelease(ctx, latest).catch(() => {});
}

export interface AfterCommandIo {
  json: boolean;
  runtime: boolean;
  isTTY: boolean;
  stderr: CommandOutput;
}

/**
 * After a successful command: start the daily check in the background, and on
 * a TTY show the one-line notice (or, with auto-update on, ask about a major).
 * It never writes to stdout and never waits for the registry.
 */
export async function afterCommand(
  ctx: UpdateContext,
  io: AfterCommandIo,
): Promise<void> {
  if (checksDisabled(ctx.env)) return;
  const state = readState(ctx);
  if (
    !isFresh(ctx, state.checkedAt) &&
    writeState(ctx, { ...state, checkedAt: ctx.now() })
  ) {
    ctx.spawnBackground(!io.json && !io.runtime);
  }
  const update = toUpdate(ctx, state.latest);
  if (!update || io.json || !io.isTTY) return;
  if (isFresh(ctx, state.notifiedAt)) return;
  writeState(ctx, { ...readState(ctx), notifiedAt: ctx.now() });
  // A runtime command only gets the notice: it must never wait on a prompt.
  if (
    !io.runtime &&
    autoUpdateOn(ctx) &&
    major(update.latest) > major(ctx.current)
  ) {
    const yes = await ctx.ask(
      `Sokosumi CLI ${update.latest} is a major release (you have ${ctx.current}); commands may change. Update now? [y/N] `,
    );
    if (!yes) return;
    try {
      const { command } = await installRelease(ctx, update.latest);
      io.stderr.write(`Installed with: ${command}\n`);
    } catch (error) {
      io.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
    return;
  }
  io.stderr.write(
    `Sokosumi CLI ${update.latest} is out (you have ${ctx.current}). Run: sokosumi update\n`,
  );
}

export async function runUpdateCommand(
  ctx: UpdateContext,
  options: {
    stdout: CommandOutput;
    json?: boolean;
    check?: boolean;
    version?: string;
  },
): Promise<void> {
  const { stdout, json = false } = options;
  if (options.version !== undefined && !RELEASE.test(options.version)) {
    throw new Error("--version must be a release such as 2.1.0");
  }
  const target = options.version ?? (await fetchLatest(ctx));
  const source = fromGitHub(ctx) ? "GitHub releases" : "the npm registry";
  if (!target) {
    throw new Error(
      `Could not reach ${source}. Try again, or run: ${manualCommand(ctx)}`,
    );
  }
  if (!options.version) {
    writeState(ctx, {
      ...readState(ctx),
      checkedAt: ctx.now(),
      latest: target,
    });
  }
  const command = manualCommand(ctx, target);

  if (options.check) {
    const report = {
      current: ctx.current,
      latest: target,
      updateAvailable: compareVersions(target, ctx.current) > 0,
      command,
    };
    stdout.write(
      json
        ? `${JSON.stringify(report)}\n`
        : report.updateAvailable
          ? `Sokosumi CLI ${target} is out (you have ${ctx.current}). Run: sokosumi update\n`
          : `Sokosumi CLI ${ctx.current} is the latest release.\n`,
    );
    return;
  }

  // Without --version, never move to an older release (a prerelease or a pack).
  if (!options.version && compareVersions(target, ctx.current) <= 0) {
    const skills = await refreshSkills(ctx);
    if (json) {
      stdout.write(
        `${JSON.stringify({ previous: ctx.current, version: ctx.current, upToDate: true, skills })}\n`,
      );
      return;
    }
    stdout.write(
      [
        `Sokosumi CLI ${ctx.current} is up to date (the newest release on ${source} is ${target}).`,
        "Skills updated:",
        ...skills.map((skill) => `  ${skill.name}  ${skill.path}`),
        "",
      ].join("\n"),
    );
    return;
  }

  const result = await installRelease(ctx, target);
  if (json) {
    stdout.write(
      `${JSON.stringify({ previous: ctx.current, version: target, ...result })}\n`,
    );
    return;
  }
  stdout.write(
    [
      `Installed Sokosumi CLI ${target} (was ${ctx.current}) with: ${result.command}`,
      "Skills updated:",
      ...result.skills.map((skill) => `  ${skill.name}  ${skill.path}`),
      "",
    ].join("\n"),
  );
}

export async function runVersionCommand(
  ctx: UpdateContext,
  { stdout, json = false }: { stdout: CommandOutput; json?: boolean },
): Promise<void> {
  const cliUpdate = await getCliUpdate(ctx);
  const autoUpdate = autoUpdateOn(ctx);
  if (json) {
    stdout.write(
      `${JSON.stringify({ version: ctx.current, autoUpdate, ...(cliUpdate ? { cliUpdate } : {}) })}\n`,
    );
    return;
  }
  stdout.write(
    [
      `Sokosumi CLI ${ctx.current}`,
      `Auto-update: ${autoUpdate ? "on" : "off"}`,
      ...(cliUpdate
        ? [`${cliUpdate.latest} is out. Run: sokosumi update`]
        : []),
      "",
    ].join("\n"),
  );
}

export async function runConfigCommand(
  ctx: UpdateContext,
  {
    args,
    stdout,
    json = false,
  }: { args: string[]; stdout: CommandOutput; json?: boolean },
): Promise<void> {
  const [action, key, value, ...rest] = args;
  if (
    action !== "set" ||
    key !== "auto-update" ||
    (value !== "on" && value !== "off") ||
    rest.length > 0
  ) {
    throw new Error("Usage: sokosumi config set auto-update on|off");
  }
  const autoUpdate = value === "on";
  const path = configPath(ctx);
  const config = existsSync(path) ? readJson(path, true) : {};
  writeJson(path, { ...config, autoUpdate });
  stdout.write(
    json ? `${JSON.stringify({ autoUpdate })}\n` : `Auto-update is ${value}.\n`,
  );
}
