import assert from "node:assert/strict";
import { test } from "vitest";

import {
  CLI_COMMAND_CATALOG,
  CLI_COMMANDS,
  formatCliCommandHelpLines,
  formatUnknownCommandUsage,
} from "../../../src/cli/commands/catalog.js";
import { runDiscoverCommand } from "../../../src/cli/commands/discover.js";

const config = {
  target: "mainnet" as const,
  apiUrl: "https://api.sokosumi.com",
  authBaseUrl: "https://api.sokosumi.com/auth",
  clientId: "mainnet-client",
  clientSecret: "",
};

test("one catalog derives discover commands, help lines, and unknown-command usage", () => {
  assert.deepEqual(
    [...CLI_COMMANDS],
    CLI_COMMAND_CATALOG.map((entry) => entry.command),
  );
  const unknownUsage = formatUnknownCommandUsage();
  assert.equal(unknownUsage, `Usage: sokosumi ${CLI_COMMANDS.join(" | ")}`);
  assert.match(unknownUsage, /\bskills\b/);
  assert.match(unknownUsage, /\bskills path\b/);
  assert.match(unknownUsage, /\bruntime run\b/);
  assert.match(unknownUsage, /\bcoworkers list\b/);
  assert.match(unknownUsage, /\bcoworkers register\b/);
  assert.match(unknownUsage, /\btasks list\b/);
  assert.match(unknownUsage, /\bjobs list\b/);
  assert.match(
    formatCliCommandHelpLines(),
    /^  sokosumi vendors create --name NAME --slug SLUG$/m,
  );
  assert.match(
    formatCliCommandHelpLines(),
    /^  sokosumi runtime run TASK_ID \[options\]$/m,
  );
  assert.match(formatCliCommandHelpLines(), /^  sokosumi skills$/m);
});

test("discover JSON lists the current command catalog", async () => {
  const output: string[] = [];
  await runDiscoverCommand({
    config,
    stdout: { write: (value) => output.push(value) },
    json: true,
  });
  const result = JSON.parse(output.join("")) as {
    apiUrl: string;
    environment: string;
    commands: string[];
  };
  assert.equal(result.apiUrl, config.apiUrl);
  assert.equal(result.environment, "mainnet");
  assert.deepEqual(result.commands, [...CLI_COMMANDS]);
});

test("discover sanitizes the API URL in JSON and text output", async () => {
  const customConfig = {
    ...config,
    target: "custom" as const,
    apiUrl:
      "https://leak-user:leak-password@host/api?api_key=leak-secret&region=west#leak-fragment",
  };

  for (const json of [true, false]) {
    const output: string[] = [];
    await runDiscoverCommand({
      config: customConfig,
      stdout: { write: (value) => output.push(value) },
      json,
    });

    assert.ok(output.join("").includes("https://host/api?region=west"));
    // The command list names `users …` commands, so match the planted values.
    assert.doesNotMatch(output.join(""), /leak-/i);
  }
});

test("discover collects Core resources with stable JSON fields", async () => {
  const output: string[] = [];
  await runDiscoverCommand({
    config,
    client: {
      get: async <T>(pathname: string) => {
        const data =
          pathname === "/v1/agents"
            ? [{ id: "agent-1", name: "Researcher", status: "ONLINE" }]
            : pathname === "/v1/coworkers"
              ? [{ id: "coworker-1", name: "Worker", capabilities: ["tasks"] }]
              : [{ id: "job-1", name: "Job", status: "RUNNING" }];
        return { data } as T;
      },
      post: async <T>() => ({ data: null }) as T,
      put: async () => {
        throw new Error("Unexpected PUT");
      },
      delete: async () => {
        throw new Error("Unexpected DELETE");
      },
      patch: async <T>() => ({ data: null }) as T,
    },
    stdout: { write: (value) => output.push(value) },
    json: true,
  });

  const result = JSON.parse(output.join("")) as {
    agents: { id: string }[];
    coworkers: { id: string }[];
    jobs: { id: string }[];
  };
  assert.equal(result.agents[0]?.id, "agent-1");
  assert.equal(result.coworkers[0]?.id, "coworker-1");
  assert.equal(result.jobs[0]?.id, "job-1");
});

test("discover JSON redacts credential assignments in errors", async () => {
  const apiKey = "discover-api-key";
  const refreshToken = "discover-refresh-token";
  const output: string[] = [];
  const client = {
    get: async <_T>() => {
      throw new Error(
        `Core API failed: apiKey=${apiKey} refreshToken=${refreshToken} ordinary detail`,
      );
    },
    post: async <T>() => ({}) as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => ({}) as T,
  };

  await runDiscoverCommand({
    config,
    client,
    stdout: { write: (value) => output.push(value) },
    json: true,
  });

  const serialized = output.join("");
  assert.doesNotMatch(serialized, new RegExp(apiKey));
  assert.doesNotMatch(serialized, new RegExp(refreshToken));
  assert.match(serialized, /ordinary detail/);
  assert.deepEqual(JSON.parse(serialized).errors, [
    {
      resource: "agents",
      message:
        "Core API failed: apiKey: [REDACTED] refreshToken: [REDACTED] ordinary detail",
    },
    {
      resource: "coworkers",
      message:
        "Core API failed: apiKey: [REDACTED] refreshToken: [REDACTED] ordinary detail",
    },
    {
      resource: "jobs",
      message:
        "Core API failed: apiKey: [REDACTED] refreshToken: [REDACTED] ordinary detail",
    },
  ]);
});
