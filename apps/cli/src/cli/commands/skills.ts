import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { CliOptions } from "../option-names.js";
import type { CommandOutput } from "./command-helpers.js";

interface SkillInfo {
  name: string;
  description: string;
  path: string;
}

/** The agents whose Skill folder we install into: `<base>/<folder>/skills/<name>`. */
export const SKILL_AGENTS = [
  { name: "claude-code", label: "Claude Code", folder: ".claude" },
  { name: "codex", label: "Codex", folder: ".codex" },
  { name: "cursor", label: "Cursor", folder: ".cursor" },
  {
    name: "agents",
    label: "Other agents (.agents)",
    folder: ".agents",
  },
] as const;

export type SkillAgent = (typeof SKILL_AGENTS)[number];

// Every bundled SKILL.md carries this in its frontmatter metadata.
const SKILL_MARKER = /^\s+source:\s*["']?masumi-network["']?\s*$/m;
// Copies from 2.0.0 and earlier have no marker. Remove once those are gone.
const LEGACY_SKILL =
  /^description:.*Sokosumi|^\s+product:\s*["']?CMO\.xyz["']?\s*$/m;

/** Where people and agents run `sokosumi skills install`; tests pass a stub. */
export interface SkillsContext {
  homeDir: string;
  cwd: string;
  /** A person at a terminal who can answer questions. */
  interactive: boolean;
  /** Asks one question on stderr and returns the answer. */
  ask: (question: string) => Promise<string>;
}

export function defaultSkillsContext(): SkillsContext {
  return {
    homeDir: homedir(),
    cwd: process.cwd(),
    interactive: process.stdin.isTTY === true && process.stderr.isTTY === true,
    ask: async (question) => {
      const prompt = createInterface({
        input: process.stdin,
        output: process.stderr,
      });
      try {
        return await prompt.question(question);
      } finally {
        prompt.close();
      }
    },
  };
}

async function dirExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// skills/ sits at package root; candidates cover dist and source layouts.
export async function resolveSkillsDir(): Promise<string> {
  const candidates = [
    new URL("../../../skills/", import.meta.url),
    new URL("../../../../skills/", import.meta.url),
  ].map((url) => fileURLToPath(url).replace(/\/$/, ""));
  for (const candidate of candidates) {
    if (await dirExists(candidate)) return candidate;
  }
  throw new Error(
    "Bundled skills directory not found. Reinstall @masumi_network/sokosumi.",
  );
}

async function readSkill(
  skillsDir: string,
  entry: string,
): Promise<SkillInfo | null> {
  const skillPath = join(skillsDir, entry);
  let content: string;
  try {
    content = await readFile(join(skillPath, "SKILL.md"), "utf8");
  } catch {
    return null;
  }
  let name = entry;
  let description = "";
  const frontmatter = content.match(/^---\n([\s\S]*?)\n---/);
  if (frontmatter) {
    const nameMatch = frontmatter[1].match(/^name:\s*(.+)$/m);
    const descriptionMatch = frontmatter[1].match(/^description:\s*(.+)$/m);
    if (nameMatch) name = nameMatch[1].trim();
    if (descriptionMatch) description = descriptionMatch[1].trim();
  }
  return { name, description, path: skillPath };
}

async function listSkills(skillsDir: string): Promise<SkillInfo[]> {
  const entries = await readdir(skillsDir, { withFileTypes: true });
  const skills: SkillInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const info = await readSkill(skillsDir, entry.name);
    if (info) skills.push(info);
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}

function bundledNames(bundledDir: string): string[] {
  return readdirSync(bundledDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(bundledDir, name, "SKILL.md")))
    .sort();
}

/** Real paths of the bundled Skills: a copy that resolves to one is never rewritten. */
function bundledPaths(bundledDir: string): Set<string> {
  return new Set(
    bundledNames(bundledDir).map((name) =>
      realpathSync(join(bundledDir, name)),
    ),
  );
}

/** Replaces `path` with a copy of `source`; a failed copy leaves `path` as it was. */
function replaceDir(source: string, path: string): void {
  const fresh = `${path}.sokosumi-new`;
  rmSync(fresh, { recursive: true, force: true });
  cpSync(source, fresh, { recursive: true });
  rmSync(path, { recursive: true, force: true });
  renameSync(fresh, path);
}

/** A copy of our Skill `name`: its name plus our marker, not just a same-named Skill. */
export function isSokosumiSkill(dir: string, name: string): boolean {
  try {
    const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? "";
    return (
      new RegExp(`^name:\\s*["']?${name}["']?\\s*$`, "m").test(frontmatter) &&
      (SKILL_MARKER.test(frontmatter) || LEGACY_SKILL.test(frontmatter))
    );
  } catch {
    return false;
  }
}

/** The agents with a folder under `base` (home, or a project). */
export function detectSkillAgents(base: string): SkillAgent[] {
  return SKILL_AGENTS.filter((agent) => existsSync(join(base, agent.folder)));
}

export interface SkillWrite {
  skill: string;
  agent: SkillAgent["name"];
  path: string;
  action: "installed" | "updated" | "skipped";
  reason?: string;
}

/**
 * Writes bundled Skill `name` to `target`. Our copies are replaced; a
 * same-named Skill from elsewhere and a source checkout stay as they are.
 * `seen` holds real paths already written, so a symlinked copy is written once.
 */
function writeSkill(
  bundledDir: string,
  name: string,
  target: string,
  seen: Set<string>,
): Pick<SkillWrite, "path" | "action" | "reason"> {
  if (!existsSync(target)) {
    // A symlink whose target is gone.
    rmSync(target, { force: true });
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(bundledDir, name), target, { recursive: true });
    seen.add(realpathSync(target));
    return { path: target, action: "installed" };
  }
  const path = realpathSync(target);
  if (path.replaceAll("\\", "/").includes("/apps/cli/skills/"))
    return { path, action: "skipped", reason: "links to a source checkout" };
  if (!isSokosumiSkill(target, name))
    return {
      path,
      action: "skipped",
      reason: `a different Skill named ${name} is there`,
    };
  if (!seen.has(path)) {
    seen.add(path);
    replaceDir(join(bundledDir, name), path);
  }
  return { path, action: "updated" };
}

/** Installs `skills` for `agents` under `base`. Running it again is safe. */
export function installSkills({
  bundledDir,
  base,
  agents,
  skills,
}: {
  bundledDir: string;
  base: string;
  agents: readonly SkillAgent[];
  skills: readonly string[];
}): SkillWrite[] {
  const seen = bundledPaths(bundledDir);
  return agents.flatMap((agent) =>
    skills.map((skill) => {
      const path = join(base, agent.folder, "skills", skill);
      // Report the folder asked for, not where a symlink leads.
      return {
        skill,
        agent: agent.name,
        ...writeSkill(bundledDir, skill, path, seen),
        path,
      };
    }),
  );
}

export interface UpdatedSkill {
  name: string;
  path: string;
}

/**
 * Replaces each installed copy of a bundled Skill, in every agent's Skill
 * folder under `bases`, with the bundled one. Missing Skills stay missing:
 * `sokosumi skills install` adds them.
 */
export async function refreshInstalledSkills(
  bundledDir: string,
  bases: string[],
): Promise<UpdatedSkill[]> {
  const names = bundledNames(bundledDir);
  const seen = bundledPaths(bundledDir);
  const updated: UpdatedSkill[] = [];
  for (const base of bases)
    for (const agent of SKILL_AGENTS)
      for (const name of names) {
        const target = join(base, agent.folder, "skills", name);
        if (!existsSync(target) || !isSokosumiSkill(target, name)) continue;
        if (seen.has(realpathSync(target))) continue;
        const result = writeSkill(bundledDir, name, target, seen);
        if (result.action === "updated")
          updated.push({ name, path: result.path });
      }
  return updated;
}

function values(value: CliOptions[string]): string[] {
  return Array.isArray(value)
    ? value
    : typeof value === "string"
      ? [value]
      : [];
}

/** Parses "1,3", "all" or "" (the default) against a numbered list. */
function pick<T>(answer: string, items: readonly T[], fallback: T[]): T[] {
  const text = answer.trim().toLowerCase();
  if (text === "") return fallback;
  if (text === "all") return [...items];
  const picked = text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((part) => {
      const index = Number(part);
      const item = Number.isInteger(index) ? items[index - 1] : undefined;
      if (item === undefined)
        throw new Error(
          `Not a choice: ${part}. Answer with numbers, such as 1,2.`,
        );
      return item;
    });
  return [...new Set(picked)];
}

function choose<T extends { name: string }>(
  kind: string,
  names: string[],
  items: readonly T[],
): T[] {
  if (names.includes("all")) return [...items];
  return names.map((name) => {
    const item = items.find((entry) => entry.name === name);
    if (!item)
      throw new Error(
        `Unknown ${kind}: ${name}. Choose from ${items.map((entry) => entry.name).join(", ")}${kind === "Skill" ? " or all" : ""}.`,
      );
    return item;
  });
}

async function runInstall({
  args,
  options,
  stdout,
  json,
  context,
  bundledDir,
  skills,
}: {
  args: string[];
  options: CliOptions;
  stdout: CommandOutput;
  json: boolean;
  context: SkillsContext;
  bundledDir: string;
  skills: SkillInfo[];
}): Promise<void> {
  if (args.length > 0) throw new Error(`Unexpected argument: ${args[0]}`);
  if (options.global && options.project)
    throw new Error("Choose --global or --project, not both.");
  const base = options.project ? context.cwd : context.homeDir;
  const where = options.project ? "this project" : "your home folder";
  const detected = detectSkillAgents(base);
  const agentNames = values(options.agent);
  const skillNames = values(options.skill);
  const ask = context.interactive && !json;
  const pathOf = (agent: SkillAgent) => join(base, agent.folder, "skills");

  let agents = choose("agent", agentNames, SKILL_AGENTS);
  if (agents.length === 0 && options.yes) {
    agents = detected;
    if (agents.length === 0)
      throw new Error(
        `No agent Skill folders found in ${where}. Choose with --agent ${SKILL_AGENTS.map((agent) => agent.name).join("|")}.`,
      );
  }
  if (agents.length === 0 && !ask)
    throw new Error(
      [
        "Nothing installed: there is no terminal to ask which agents.",
        detected.length
          ? `Agent Skill folders in ${where}: ${detected.map((agent) => `${agent.name} (${pathOf(agent)})`).join(", ")}.`
          : `No agent Skill folders found in ${where}.`,
        "Choose with --agent NAME (repeatable), or --yes for every agent found.",
        "--skill NAME (repeatable) or --skill all picks the Skills; the default is sokosumi.",
        "Example: sokosumi skills install --agent claude-code --skill sokosumi",
      ].join("\n"),
    );
  if (agents.length === 0) {
    const home = (path: string) =>
      path.startsWith(`${context.homeDir}/`)
        ? `~${path.slice(context.homeDir.length)}`
        : path;
    const lines = SKILL_AGENTS.map((agent, index) =>
      `  ${index + 1}. ${agent.label.padEnd(24)}${home(pathOf(agent)).padEnd(26)}${detected.includes(agent) ? "found" : ""}`.trimEnd(),
    );
    const fallback = detected.length ? detected : [];
    const answer = await context.ask(
      `Install Sokosumi Skills for which agents?\n${lines.join("\n")}\nNumbers, such as 1,2${fallback.length ? ` [${fallback.map((agent) => SKILL_AGENTS.indexOf(agent) + 1).join(",")}]` : ""}: `,
    );
    agents = pick(answer, SKILL_AGENTS, fallback);
    if (agents.length === 0)
      throw new Error("No agents chosen. Nothing installed.");
  }

  let chosen = choose("Skill", skillNames, skills).map((skill) => skill.name);
  if (chosen.length === 0) {
    const fallback = skills.filter((skill) => skill.name === "sokosumi");
    if (ask && !options.yes) {
      const lines = skills.map((skill, index) => {
        const text = skill.description.replace(/^"|"$/g, "");
        return `  ${index + 1}. ${skill.name.padEnd(10)}${text.length > 72 ? `${text.slice(0, 71)}…` : text}`;
      });
      const answer = await context.ask(
        `Which Skills?\n${lines.join("\n")}\nNumbers, or all [${skills.indexOf(fallback[0]!) + 1}]: `,
      );
      chosen = pick(answer, skills, fallback).map((skill) => skill.name);
    } else chosen = fallback.map((skill) => skill.name);
  }

  const results = installSkills({ bundledDir, base, agents, skills: chosen });
  if (json) {
    stdout.write(
      `${JSON.stringify({ scope: options.project ? "project" : "global", base, results })}\n`,
    );
    return;
  }
  const label = (name: string) =>
    SKILL_AGENTS.find((agent) => agent.name === name)?.label ?? name;
  const verb = {
    installed: "Installed",
    updated: "Updated",
    skipped: "Skipped",
  };
  stdout.write(
    `${[
      ...results.map(
        (result) =>
          `${verb[result.action]} ${result.skill} for ${label(result.agent)}: ${result.path}${result.reason ? ` (${result.reason})` : ""}`,
      ),
      "New agent sessions load them. sokosumi update keeps them current.",
    ].join("\n")}\n`,
  );
}

interface SkillsCommandOptions {
  subcommand?: string;
  args?: string[];
  options?: CliOptions;
  stdout: CommandOutput;
  stderr?: CommandOutput;
  json?: boolean;
  context?: SkillsContext;
}

export async function runSkillsCommand({
  subcommand,
  args = [],
  options = {},
  stdout,
  stderr = process.stderr,
  json = false,
  context = defaultSkillsContext(),
}: SkillsCommandOptions): Promise<void> {
  const skillsDir = await resolveSkillsDir();
  const skills = await listSkills(skillsDir);

  if (subcommand === "install") {
    await runInstall({
      args,
      options,
      stdout,
      json,
      context,
      bundledDir: skillsDir,
      skills,
    });
    return;
  }
  if (subcommand === "path") {
    // Deprecated in 2.1 (SOKD-574): remove in the next major release.
    stderr.write(
      "sokosumi skills path is deprecated and goes away in the next major release. Use sokosumi skills install, or sokosumi skills --json for the paths.\n",
    );
    stdout.write(
      json ? `${JSON.stringify({ skillsDir })}\n` : `${skillsDir}\n`,
    );
    return;
  }
  if (subcommand !== undefined) {
    throw new Error(
      `Unknown skills subcommand: ${subcommand}. Use "skills" or "skills install".`,
    );
  }

  if (json) {
    stdout.write(`${JSON.stringify({ skillsDir, skills })}\n`);
    return;
  }

  const lines = [
    "Sokosumi skills bundled with this CLI:",
    "",
    ...skills.flatMap((skill) => [
      `  ${skill.name}`,
      `    ${skill.description}`,
      `    ${skill.path}`,
    ]),
    "",
    'Start with the "sokosumi" skill. sokosumi skills install copies it into',
    "your agents' Skill folders (Claude Code, Codex, Cursor, .agents).",
  ];
  stdout.write(`${lines.join("\n")}\n`);
}
