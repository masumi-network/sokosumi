import assert from "node:assert/strict";
import { test } from "vitest";

import { runSkillsCommand } from "../../../src/cli/commands/skills.js";

test("skills command finds the bundled skills including sokosumi", async () => {
  const output: string[] = [];
  await runSkillsCommand({
    stdout: { write: (value) => output.push(value) },
    json: true,
  });
  const { skillsDir, skills } = JSON.parse(output.join("")) as {
    skillsDir: string;
    skills: { name: string; description: string; path: string }[];
  };
  assert.ok(skillsDir.endsWith("skills"));
  const names = skills.map((skill) => skill.name);
  assert.ok(
    names.includes("sokosumi"),
    `expected the sokosumi skill, got ${names.join(", ")}`,
  );
  const sokosumi = skills.find((skill) => skill.name === "sokosumi");
  assert.ok(sokosumi);
  assert.ok(sokosumi.description.length > 0);
  assert.ok(sokosumi.path.endsWith("sokosumi"));
});

test("skills path prints only the skills directory", async () => {
  const output: string[] = [];
  await runSkillsCommand({
    subcommand: "path",
    stderr: { write: () => true },
    stdout: { write: (value) => output.push(value) },
  });
  assert.ok(output.join("").trim().endsWith("skills"));
});

test("unknown skills subcommand is rejected", async () => {
  await assert.rejects(
    runSkillsCommand({
      subcommand: "bogus",
      stdout: { write: () => undefined },
    }),
    /Unknown skills subcommand/,
  );
});

test("skills path still prints the folder, with a deprecation notice on stderr", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  await runSkillsCommand({
    subcommand: "path",
    json: true,
    stdout: { write: (value) => stdout.push(String(value)) },
    stderr: { write: (value) => stderr.push(String(value)) },
  });
  assert.ok(
    (JSON.parse(stdout.join("")) as { skillsDir: string }).skillsDir.endsWith(
      "skills",
    ),
  );
  assert.equal(
    stderr.join(""),
    "sokosumi skills path is deprecated and goes away in the next major release. Use sokosumi skills install, or sokosumi skills --json for the paths.\n",
  );
});

test("skills path still prints the folder, with a deprecation notice on stderr", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  await runSkillsCommand({
    subcommand: "path",
    json: true,
    stdout: { write: (value) => stdout.push(String(value)) },
    stderr: { write: (value) => stderr.push(String(value)) },
  });
  assert.ok(
    (JSON.parse(stdout.join("")) as { skillsDir: string }).skillsDir.endsWith(
      "skills",
    ),
  );
  assert.equal(
    stderr.join(""),
    "sokosumi skills path is deprecated and goes away in the next major release. Use sokosumi skills install, or sokosumi skills --json for the paths.\n",
  );
});
