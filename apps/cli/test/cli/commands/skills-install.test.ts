import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  detectSkillAgents,
  isSokosumiSkill,
  refreshInstalledSkills,
  resolveSkillsDir,
  runSkillsCommand,
  SKILL_AGENTS,
  type SkillsContext,
  type SkillWrite,
} from "../../../src/cli/commands/skills.js";
import { runCli } from "../../../src/cli/index.js";
import type { CliOptions } from "../../../src/cli/option-names.js";

const bundled = await resolveSkillsDir();
const BUNDLED = readdirSync(bundled).filter((name) =>
  existsSync(join(bundled, name, "SKILL.md")),
);

function folders(): { home: string; cwd: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sokosumi-install-")));
  mkdirSync(join(root, "home"));
  mkdirSync(join(root, "project"));
  return { home: join(root, "home"), cwd: join(root, "project") };
}

function context(
  base: { home: string; cwd: string },
  answers: string[] = [],
  interactive = false,
): SkillsContext & { questions: string[] } {
  const questions: string[] = [];
  return {
    homeDir: base.home,
    cwd: base.cwd,
    interactive,
    questions,
    ask: async (question) => {
      questions.push(question);
      const answer = answers.shift();
      if (answer === undefined)
        throw new Error(`Unexpected question: ${question}`);
      return answer;
    },
  };
}

async function install(
  ctx: SkillsContext,
  options: CliOptions,
): Promise<{ scope: string; base: string; results: SkillWrite[] }> {
  const output: string[] = [];
  await runSkillsCommand({
    subcommand: "install",
    options,
    json: true,
    context: ctx,
    stdout: { write: (value) => output.push(String(value)) },
  });
  return JSON.parse(output.join(""));
}

const skillText = (dir: string) => readFileSync(join(dir, "SKILL.md"), "utf8");

test("every bundled Skill, cuso too, carries our marker and is recognised", () => {
  assert.deepEqual([...BUNDLED].sort(), [
    "agents",
    "coworker",
    "cuso",
    "jobs",
    "sokosumi",
    "tasks",
    "watch",
  ]);
  for (const name of BUNDLED) {
    assert.match(
      skillText(join(bundled, name)),
      /^ {2}source: masumi-network$/m,
      name,
    );
    assert.ok(isSokosumiSkill(join(bundled, name), name), name);
  }
});

test("a same-named Skill from elsewhere is not ours, with or without the word Sokosumi", () => {
  const { home } = folders();
  const dir = join(home, "tasks");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "SKILL.md"),
    '---\nname: tasks\ndescription: "A to-do helper"\n---\n',
  );
  assert.equal(isSokosumiSkill(dir, "tasks"), false);
  // Our marker under another name doesn't make it our Skill of this name.
  assert.equal(isSokosumiSkill(join(bundled, "jobs"), "tasks"), false);
});

for (const agent of SKILL_AGENTS)
  test(`detects ${agent.name} from ${agent.folder} and installs into ${agent.folder}/skills`, async () => {
    const base = folders();
    mkdirSync(join(base.home, agent.folder));
    assert.deepEqual(
      detectSkillAgents(base.home).map((found) => found.name),
      [agent.name],
    );
    const { results } = await install(context(base), { yes: true });
    const path = join(base.home, agent.folder, "skills", "sokosumi");
    assert.deepEqual(results, [
      { skill: "sokosumi", agent: agent.name, path, action: "installed" },
    ]);
    assert.equal(skillText(path), skillText(join(bundled, "sokosumi")));
  });

test("flags install the chosen Skills for the chosen agents; a rerun is safe", async () => {
  const base = folders();
  const ctx = context(base);
  const options = {
    agent: ["claude-code", "codex"],
    skill: ["sokosumi", "cuso"],
  };
  const first = await install(ctx, options);
  assert.equal(first.scope, "global");
  assert.deepEqual(
    first.results.map(({ agent, skill, action, path }) => [
      agent,
      skill,
      action,
      path,
    ]),
    [
      [
        "claude-code",
        "sokosumi",
        "installed",
        join(base.home, ".claude/skills/sokosumi"),
      ],
      [
        "claude-code",
        "cuso",
        "installed",
        join(base.home, ".claude/skills/cuso"),
      ],
      [
        "codex",
        "sokosumi",
        "installed",
        join(base.home, ".codex/skills/sokosumi"),
      ],
      ["codex", "cuso", "installed", join(base.home, ".codex/skills/cuso")],
    ],
  );
  assert.ok(existsSync(join(base.home, ".claude/skills/sokosumi/references")));

  const again = await install(ctx, options);
  assert.deepEqual(
    again.results.map((result) => result.action),
    ["updated", "updated", "updated", "updated"],
  );
  assert.equal(
    skillText(join(base.home, ".codex/skills/cuso")),
    skillText(join(bundled, "cuso")),
  );
});

test("--skill all installs every bundled Skill; --project installs here", async () => {
  const base = folders();
  const { scope, results } = await install(context(base), {
    agent: "cursor",
    skill: "all",
    project: true,
  });
  assert.equal(scope, "project");
  assert.deepEqual(
    results.map((result) => result.path),
    [...BUNDLED].sort().map((name) => join(base.cwd, ".cursor/skills", name)),
  );
  assert.equal(existsSync(join(base.home, ".cursor")), false);
});

test("a same-named Skill from elsewhere is left alone and reported", async () => {
  const base = folders();
  const theirs = join(base.home, ".claude/skills/tasks");
  mkdirSync(theirs, { recursive: true });
  writeFileSync(
    join(theirs, "SKILL.md"),
    '---\nname: tasks\ndescription: "A to-do helper"\n---\n',
  );
  const { results } = await install(context(base), {
    agent: "claude-code",
    skill: "tasks",
  });
  assert.deepEqual(results, [
    {
      skill: "tasks",
      agent: "claude-code",
      path: theirs,
      action: "skipped",
      reason: "a different Skill named tasks is there",
    },
  ]);
  assert.match(skillText(theirs), /to-do helper/);
});

test("without a terminal and without flags it installs nothing and says how to choose", async () => {
  const base = folders();
  mkdirSync(join(base.home, ".claude"));
  await assert.rejects(install(context(base), {}), (error: Error) => {
    assert.match(
      error.message,
      /^Nothing installed: there is no terminal to ask which agents\./,
    );
    assert.match(
      error.message,
      new RegExp(`claude-code \\(${join(base.home, ".claude/skills")}\\)`),
    );
    assert.match(error.message, /--agent NAME \(repeatable\), or --yes/);
    return true;
  });
  assert.equal(existsSync(join(base.home, ".claude/skills")), false);
});

test("--yes with no agent folders found asks for --agent", async () => {
  await assert.rejects(
    install(context(folders()), { yes: true }),
    /No agent Skill folders found in your home folder\. Choose with --agent claude-code\|codex\|cursor\|agents/,
  );
});

test("in a terminal it asks for agents and Skills, defaulting to found agents and sokosumi", async () => {
  const base = folders();
  mkdirSync(join(base.home, ".claude"));
  mkdirSync(join(base.home, ".agents"));
  const ctx = context(base, ["", ""], true);
  const output: string[] = [];
  await runSkillsCommand({
    subcommand: "install",
    context: ctx,
    stdout: { write: (value) => output.push(String(value)) },
  });
  assert.equal(ctx.questions.length, 2);
  assert.match(ctx.questions[0]!, /Install Sokosumi Skills for which agents\?/);
  assert.match(
    ctx.questions[0]!,
    /1\. Claude Code +~\/\.claude\/skills +found\n/,
  );
  assert.match(ctx.questions[0]!, /\[1,4\]: $/);
  assert.match(ctx.questions[1]!, /Which Skills\?/);
  assert.match(ctx.questions[1]!, / cuso /);
  assert.equal(
    output.join(""),
    `Installed sokosumi for Claude Code: ${join(base.home, ".claude/skills/sokosumi")}\n` +
      `Installed sokosumi for Other agents (.agents): ${join(base.home, ".agents/skills/sokosumi")}\n` +
      "New agent sessions load them. sokosumi update keeps them current.\n",
  );

  const picked = context(base, ["3", "all"], true);
  await runSkillsCommand({
    subcommand: "install",
    context: picked,
    stdout: { write: () => true },
  });
  assert.deepEqual(
    readdirSync(join(base.home, ".cursor/skills")).sort(),
    [...BUNDLED].sort(),
  );
  await assert.rejects(
    runSkillsCommand({
      subcommand: "install",
      context: context(base, ["9"], true),
      stdout: { write: () => true },
    }),
    /Not a choice: 9/,
  );
});

test("unknown agents and Skills, and --global with --project, are refused", async () => {
  const ctx = context(folders());
  await assert.rejects(
    install(ctx, { agent: "vim" }),
    /Unknown agent: vim\. Choose from claude-code, codex, cursor, agents\./,
  );
  await assert.rejects(
    install(ctx, { agent: "codex", skill: "bogus" }),
    /Unknown Skill: bogus\. Choose from .*cuso.* or all\./,
  );
  await assert.rejects(
    install(ctx, { agent: "codex", global: true, project: true }),
    /Choose --global or --project, not both\./,
  );
});

test("update refreshes an installed cuso from before the marker, with the real bundled Skills", async () => {
  const { home } = folders();
  // A 2.0.0 copy: no marker, older body.
  const cuso = join(home, ".claude/skills/cuso");
  cpSync(join(bundled, "cuso"), cuso, { recursive: true });
  writeFileSync(
    join(cuso, "SKILL.md"),
    `${skillText(cuso).replace(/^ {2}source: masumi-network\n/m, "")}\nOld body.\n`,
  );
  assert.doesNotMatch(skillText(cuso), /source: masumi-network/);
  const sokosumi = join(home, ".agents/skills/sokosumi");
  cpSync(join(bundled, "sokosumi"), sokosumi, { recursive: true });
  writeFileSync(join(sokosumi, "stale.md"), "old");
  mkdirSync(join(home, ".codex/skills"), { recursive: true });
  symlinkSync(sokosumi, join(home, ".codex/skills/sokosumi"));

  const updated = await refreshInstalledSkills(bundled, [home]);

  assert.deepEqual(
    updated.sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: "cuso", path: cuso },
      { name: "sokosumi", path: sokosumi },
    ],
  );
  assert.equal(skillText(cuso), skillText(join(bundled, "cuso")));
  assert.equal(existsSync(join(sokosumi, "stale.md")), false);
  // Refresh never installs a missing Skill.
  assert.equal(existsSync(join(home, ".claude/skills/sokosumi")), false);
});

test("sokosumi skills install runs through the CLI, and its flags work nowhere else", async () => {
  const base = folders();
  const output: string[] = [];
  await runCli(
    [
      "skills",
      "install",
      "--agent",
      "codex",
      "--agent",
      "cursor",
      "--skill",
      "watch",
      "--json",
    ],
    {
      skills: context(base),
      stdout: { write: (value) => output.push(String(value)) },
    },
  );
  const { results } = JSON.parse(output.join("")) as { results: SkillWrite[] };
  assert.deepEqual(
    results.map((result) => `${result.agent}:${result.skill}:${result.action}`),
    ["codex:watch:installed", "cursor:watch:installed"],
  );
  await assert.rejects(
    runCli(["tasks", "list", "--yes"], {
      skills: context(base),
      stdout: { write: () => true },
    }),
    /--yes only works with sokosumi skills install and coworkers setup\./,
  );
});

test("menu answers tolerate a trailing comma, and reports name the folder asked for", async () => {
  const base = folders();
  const output: string[] = [];
  await runSkillsCommand({
    subcommand: "install",
    json: false,
    context: context(base, ["2,", "5,"], true),
    stdout: { write: (value) => output.push(String(value)) },
  });
  assert.match(
    output.join(""),
    new RegExp(
      `^Installed sokosumi for Codex: ${join(base.home, ".codex/skills/sokosumi")}$`,
      "m",
    ),
  );
  // A rerun reports the same path as the install.
  const again = await install(context(base), { agent: "codex" });
  assert.equal(
    again.results[0]?.path,
    join(base.home, ".codex/skills/sokosumi"),
  );
  assert.equal(again.results[0]?.action, "updated");
});
