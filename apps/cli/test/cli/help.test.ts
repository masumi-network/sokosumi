import assert from "node:assert/strict";
import { test } from "vitest";

import {
  CLI_COMMAND_CATALOG,
  type CliCommandCatalogEntry,
} from "../../src/cli/commands/catalog.js";
import { HELP_GROUPS } from "../../src/cli/help.js";
import { type CliDependencies, runCli } from "../../src/cli/index.js";
import {
  GLOBAL_BOOLEAN_FLAG_BY_TOKEN,
  GLOBAL_VALUE_OPTIONS,
} from "../../src/cli/option-names.js";

const noCore = {
  get: async () => {
    throw new Error("Core should not be called");
  },
  post: async () => {
    throw new Error("Core should not be called");
  },
  put: async () => {
    throw new Error("Core should not be called");
  },
  patch: async () => {
    throw new Error("Core should not be called");
  },
  delete: async () => {
    throw new Error("Core should not be called");
  },
};

async function run(
  argv: string[],
  dependencies: CliDependencies = {},
): Promise<string> {
  const output: string[] = [];
  await runCli(argv, {
    env: { SOKOSUMI_API_URL: "https://api.example.test" },
    coreClient: noCore,
    tuiFn: async () => {
      throw new Error("TUI should not launch");
    },
    ...dependencies,
    stdout: { write: (value) => output.push(String(value)) },
  });
  return output.join("");
}

async function fail(
  argv: string[],
): Promise<{ message: string; json: string }> {
  const output: string[] = [];
  let message = "";
  try {
    await runCli([...argv, "--json"], {
      env: { SOKOSUMI_API_URL: "https://api.example.test" },
      coreClient: noCore,
      stdout: { write: (value) => output.push(String(value)) },
    });
  } catch (error) {
    message = (error as Error).message;
  }
  assert.notEqual(message, "", `${argv.join(" ")} should fail`);
  return { message, json: JSON.parse(output.join("")).error as string };
}

const groupOf = (command: string) => command.split(" ")[0]!;
// Deprecated commands still run but help leaves them out.
const LISTED = (
  CLI_COMMAND_CATALOG as readonly CliCommandCatalogEntry[]
).filter((row) => !row.hidden);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("every command group has one help entry, and no entry is stale", () => {
  const groups = [
    ...new Set(CLI_COMMAND_CATALOG.map((row) => groupOf(row.command))),
  ];
  assert.deepEqual(
    [...HELP_GROUPS.map((group) => group.name)].sort(),
    groups.sort(),
  );
  for (const group of HELP_GROUPS)
    assert.match(group.summary, /^[A-Z].{8,58}[^.]$/, group.name);
});

test("help, --help and -h print one short overview of the groups", async () => {
  const overview = await run(["help"]);
  assert.equal(await run(["--help"]), overview);
  assert.equal(await run(["-h"]), overview);

  const lines = overview.trimEnd().split("\n");
  assert.ok(lines.length <= 52, `overview has ${lines.length} lines`);
  for (const line of lines) assert.ok(line.length <= 100, line);
  assert.match(overview, /sokosumi auth login/);
  assert.match(overview, /sokosumi skills install/);
  assert.match(overview, /sokosumi help GROUP/);
  assert.match(overview, /sokosumi help --all/);
  for (const group of HELP_GROUPS)
    assert.match(
      overview,
      new RegExp(`^  ${escape(group.name)} +${escape(group.summary)}$`, "m"),
    );
  for (const token of Object.keys(GLOBAL_BOOLEAN_FLAG_BY_TOKEN))
    assert.match(overview, new RegExp(`${escape(token)}\\b`));
  for (const name of GLOBAL_VALUE_OPTIONS)
    assert.match(overview, new RegExp(`--${escape(name)}\\b`));
  // No command list: that's what made the old help 750 lines long.
  assert.doesNotMatch(overview, /sokosumi chats send-message/);
});

test("help GROUP and GROUP --help list that group's commands and notes", async () => {
  const tasks = await run(["help", "tasks"]);
  assert.equal(await run(["tasks", "--help"]), tasks);
  const rows = CLI_COMMAND_CATALOG.filter(
    (row) => groupOf(row.command) === "tasks",
  );
  for (const row of rows)
    assert.match(
      tasks,
      new RegExp(
        `^  sokosumi ${escape(row.command)}${row.usage ? ` ${escape(row.usage)}` : ""}$`,
        "m",
      ),
    );
  assert.doesNotMatch(tasks, /sokosumi chats /);
  assert.match(tasks, /--organization-slug WORKSPACE_SLUG/);
  assert.match(tasks, /sokosumi help tasks COMMAND/);
  assert.match(tasks, /--label NAME \(repeatable\)/);
  assert.match(tasks, /--remove-label NAME/);
  assert.match(
    tasks,
    /tasks wait --task TASK_ID returns on that Task's next event/,
  );
  assert.match(tasks, /exits 8 and prints --cursor CURSOR/);

  const skills = await run(["skills", "--help"]);
  assert.match(skills, /^  sokosumi skills install /m);
  // Deprecated: it still runs, but help leaves it out.
  assert.doesNotMatch(skills, /skills path/);
});

test("help GROUP COMMAND matches GROUP COMMAND --help", async () => {
  const help = await run(["help", "tasks", "get"]);
  assert.equal(await run(["tasks", "get", "--help"]), help);
  assert.match(help, /^Usage: sokosumi tasks get TASK_ID/);
  assert.match(help, /sokosumi help tasks/);
});

test("help --all lists every command for agents, grouped", async () => {
  const all = await run(["help", "--all"]);
  assert.equal(await run(["--help", "--all"]), all);
  for (const row of LISTED)
    assert.match(
      all,
      new RegExp(`^  sokosumi ${escape(row.command)}( |$)`, "m"),
    );
  for (const group of HELP_GROUPS)
    assert.match(
      all,
      new RegExp(`^${escape(group.name)}: ${escape(group.summary)}$`, "m"),
    );
  assert.match(all, /--query KEY=VALUE/);
});

test("help --json prints every command once, with its group", async () => {
  const parsed = JSON.parse(await run(["help", "--json"])) as {
    version: string;
    groups: {
      name: string;
      summary: string;
      commands: { command: string; usage: string; operation?: string }[];
    }[];
    globalOptions: string[];
  };
  assert.equal(await run(["--help", "--json"]), `${JSON.stringify(parsed)}\n`);
  const commands = parsed.groups.flatMap((group) =>
    group.commands.map((row) => row.command),
  );
  assert.deepEqual(
    [...commands].sort(),
    LISTED.map((row) => row.command).sort(),
  );
  for (const group of parsed.groups)
    for (const row of group.commands)
      assert.equal(groupOf(row.command), group.name);
  const tasks = parsed.groups.find((group) => group.name === "tasks");
  assert.equal(
    tasks?.commands.find((row) => row.command === "tasks files")?.operation,
    "GET /tasks/{id}/files",
  );
  assert.ok(parsed.globalOptions.includes("--api-url URL"));

  const one = JSON.parse(
    await run(["help", "jobs", "--json"]),
  ) as typeof parsed;
  assert.deepEqual(
    one.groups.map((group) => group.name),
    ["jobs"],
  );
});

test("an unknown command suggests the closest ones and never lists everything", async () => {
  const cases: [string[], RegExp][] = [
    [["taks"], /^Did you mean:\n {2}sokosumi tasks$/m],
    [["taks", "list"], /^ {2}sokosumi tasks list$/m],
    [["tasks", "lsit"], /^ {2}sokosumi tasks list$/m],
    [["chats", "mesages"], /^ {2}sokosumi chats messages$/m],
    [["sokobots"], /^ {2}sokosumi soko-bots$/m],
    [["help", "taks"], /^ {2}sokosumi tasks$/m],
  ];
  for (const [argv, suggestion] of cases) {
    const { message, json } = await fail(argv);
    assert.equal(json, message);
    const shown = argv[0] === "help" ? argv.slice(1) : argv;
    assert.match(
      message,
      new RegExp(`^Unknown command: sokosumi ${escape(shown.join(" "))}\\.`),
    );
    assert.match(message, suggestion, argv.join(" "));
    assert.match(message, /Run sokosumi help/);
    assert.ok(message.split("\n").length <= 8, message);
  }
  const nothing = await fail(["zzzzzz"]);
  assert.doesNotMatch(nothing.message, /Did you mean/);
  assert.match(nothing.message, /Run sokosumi help for the command groups/);
});

test("a group without a command points to its help", async () => {
  const { message } = await fail(["chats"]);
  assert.match(
    message,
    /^sokosumi chats needs a command\. Run sokosumi help chats/,
  );
});

test("--all only goes with help", async () => {
  const { message } = await fail(["tasks", "list", "--all"]);
  assert.match(message, /--all only works with sokosumi help/);
});

test("--agent goes with coworkers setup, nowhere else", async () => {
  // Past the flag check the run fails for another reason (no login), never the misplaced-flag error.
  const past = await fail(["coworkers", "setup", "--agent", "claude-code"]);
  assert.doesNotMatch(past.message, /only works with/);
  const other = await fail([
    "coworkers",
    "setup",
    "--agent",
    "codex",
    "--skill",
    "x",
  ]);
  assert.match(
    other.message,
    /--skill only works with sokosumi skills install/,
  );
  const { message } = await fail(["tasks", "list", "--agent", "claude-code"]);
  assert.match(message, /--agent only works with sokosumi skills install/);
});

test("bare sokosumi prints the overview without a terminal, the TUI with one", async () => {
  assert.equal(await run([], { interactive: false }), await run(["help"]));
  let launched = false;
  await run([], {
    interactive: true,
    tuiFn: async () => {
      launched = true;
      return { tui: true };
    },
  });
  assert.equal(launched, true);
});

test("a one-command group doesn't ask for a COMMAND", async () => {
  assert.doesNotMatch(await run(["help", "version"]), /COMMAND/);
  assert.match(await run(["help", "jobs"]), /sokosumi help jobs COMMAND/);
});

const signedOut = {
  getApiKeyCredentials: () => null,
  getAuthTokenAsync: async () => null,
  getAuthMethod: () => null,
  getCredentials: () => null,
} as unknown as CliDependencies["authManager"];

test("sokosumi status opens the status screen in a terminal", async () => {
  let launched = false;
  await run(["status"], {
    interactive: true,
    authManager: signedOut,
    tuiFn: async () => {
      launched = true;
      return { tui: true };
    },
  });
  assert.equal(launched, true);
});

test("sokosumi status prints the status without a terminal, for agents", async () => {
  const text = await run(["status"], {
    interactive: false,
    authManager: signedOut,
  });
  assert.match(text, /^Sokosumi CLI \d+\.\d+\.\d+\n/);
  assert.match(text, /^Authenticated: no$/m);
  assert.match(text, /^API URL: https:\/\/api\.example\.test/m);
  assert.match(text, /^Sign in with sokosumi auth login\.$/m);

  // --json never opens the screen, even in a terminal.
  const parsed = JSON.parse(
    await run(["status", "--json"], {
      interactive: true,
      authManager: signedOut,
    }),
  ) as Record<string, unknown>;
  assert.match(String(parsed.version), /^\d+\.\d+\.\d+/);
  assert.equal(parsed.authenticated, false);
  assert.equal(parsed.apiUrl, "https://api.example.test");
});

test("sokosumi status takes no arguments", async () => {
  const { message } = await fail(["status", "now"]);
  assert.match(message, /Unexpected argument: now/);
});

test("the label flags show in each command's help and in help --json", async () => {
  assert.equal(
    await run(["tasks", "update", "--help"]),
    "Usage: sokosumi tasks update TASK_ID [--organization-slug WORKSPACE_SLUG] [--label NAME]... [--remove-label NAME]...\nRun sokosumi help tasks for the options it takes.\n",
  );
  assert.match(
    await run(["tasks", "create", "--help"]),
    /^Usage: sokosumi tasks create .*\[--label NAME\]\.\.\.\n/,
  );
  assert.match(
    await run(["tasks", "list", "--help"]),
    /^Usage: sokosumi tasks list \[--label NAME\] /,
  );
  const usage = new Map(
    (
      JSON.parse(await run(["help", "--json"])) as {
        groups: { commands: { command: string; usage: string }[] }[];
      }
    ).groups.flatMap((group) =>
      group.commands.map((row) => [row.command, row.usage] as const),
    ),
  );
  assert.match(usage.get("tasks list") ?? "", /--label NAME/);
  assert.match(usage.get("tasks create") ?? "", /--label NAME/);
  assert.match(
    usage.get("tasks update") ?? "",
    /--label NAME\]\.\.\. \[--remove-label NAME\]/,
  );
});
