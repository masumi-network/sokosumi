import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoreHttpClient } from "../../../src/api/http-client.js";
import {
  parseDuration,
  runTasksWait,
} from "../../../src/cli/commands/tasks-wait.js";
import {
  buildJsonError,
  CliError,
  classifyError,
  EXIT_CODES,
} from "../../../src/cli/errors.js";

const TASK = "01a12fd2-9136-74bc-8c50-fe4bd659d4ae";

/** A client that answers each GET path from a queue of responses, last one repeating. */
function scriptedClient(
  script: Record<string, unknown[]>,
  paths: string[] = [],
): CoreHttpClient {
  const unexpected = async () => {
    throw new Error("Unexpected write");
  };
  return {
    get: async <T>(path: string) => {
      paths.push(path);
      const key = Object.keys(script).find((prefix) => path.startsWith(prefix));
      if (!key) throw new Error(`Unexpected GET ${path}`);
      const queue = script[key];
      return { data: queue.length > 1 ? queue.shift() : queue[0] } as T;
    },
    post: unexpected,
    put: unexpected,
    patch: unexpected,
    delete: unexpected,
  };
}

function clock() {
  let now = 0;
  const slept: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      slept.push(ms);
      now += ms;
    },
    slept,
  };
}

test("parseDuration reads units and bare seconds and rejects the rest", () => {
  assert.equal(parseDuration("10m"), 600_000);
  assert.equal(parseDuration("90"), 90_000);
  assert.equal(parseDuration("1h"), 3_600_000);
  assert.equal(parseDuration("500ms"), 500);
  for (const bad of ["0", "-1m", "ten", "1d", ""])
    assert.throws(
      () => parseDuration(bad),
      (error: Error) => classifyError(error).exitCode === EXIT_CODES.VALIDATION,
    );
});

test("tasks wait --task returns the Task's next event and its cursor", async () => {
  const paths: string[] = [];
  const output: string[] = [];
  const time = clock();
  await runTasksWait({
    client: scriptedClient(
      {
        [`/v1/tasks/${TASK}/events?limit=100&cursor=evt-2`]: [
          [],
          [{ id: "evt-3", comment: "Use the second option" }],
        ],
        [`/v1/tasks/${TASK}/events?limit=100`]: [
          [{ id: "evt-1" }, { id: "evt-2" }],
        ],
      },
      paths,
    ),
    stdout: { write: (value) => output.push(value) },
    json: true,
    options: { task: TASK },
    ...time,
  });
  assert.deepEqual(JSON.parse(output.join("")), {
    taskId: TASK,
    events: [{ id: "evt-3", comment: "Use the second option" }],
    cursor: "evt-3",
  });
  assert.deepEqual(time.slept, [10_000]);
  assert.equal(paths.length, 3);
});

test("tasks wait --cursor resumes after that event without reading the history", async () => {
  const paths: string[] = [];
  const output: string[] = [];
  await runTasksWait({
    client: scriptedClient(
      {
        [`/v1/tasks/${TASK}/events?limit=100&cursor=evt-2`]: [
          [{ id: "evt-3", status: "READY" }],
        ],
      },
      paths,
    ),
    stdout: { write: (value) => output.push(value) },
    options: { task: TASK, cursor: "evt-2" },
    ...clock(),
  });
  assert.deepEqual(paths, [`/v1/tasks/${TASK}/events?limit=100&cursor=evt-2`]);
  assert.match(output.join(""), /event evt-3 status: READY\ncursor: evt-3/);
});

test("tasks wait times out with exit code 8 and the cursor to resume", async () => {
  const time = clock();
  await assert.rejects(
    runTasksWait({
      client: scriptedClient({
        [`/v1/tasks/${TASK}/events?limit=100&cursor=evt-2`]: [[]],
      }),
      stdout: { write: () => undefined },
      options: { task: TASK, cursor: "evt-2", timeout: "25s" },
      ...time,
    }),
    (error: Error & { cursor?: string }) => {
      assert.equal(classifyError(error).exitCode, EXIT_CODES.TIMEOUT);
      assert.equal(error.cursor, "evt-2");
      assert.match(
        error.message,
        new RegExp(`tasks wait --task ${TASK} --cursor evt-2$`),
      );
      return true;
    },
  );
  assert.deepEqual(time.slept, [10_000, 10_000, 5_000]);
});

test("tasks wait without --task returns on a new notification", async () => {
  const output: string[] = [];
  await runTasksWait({
    client: scriptedClient({
      "/v1/notifications?limit=1": [[{ id: "n-1" }]],
      "/v1/notifications?limit=50": [
        [{ id: "n-1" }],
        [{ id: "n-3" }, { id: "n-2" }, { id: "n-1" }],
      ],
      "/v1/tasks?": [[]],
    }),
    stdout: { write: (value) => output.push(value) },
    json: true,
    ...clock(),
  });
  const result = JSON.parse(output.join(""));
  assert.deepEqual(
    result.notifications.map((item: { id: string }) => item.id),
    ["n-3", "n-2"],
  );
  assert.equal(result.cursor, "n-3");
  assert.equal(result.mentionedTasks, undefined);
});

test("tasks wait without --task returns on a new unanswered mention", async () => {
  const paths: string[] = [];
  const output: string[] = [];
  await runTasksWait({
    client: scriptedClient(
      {
        "/v1/notifications?limit=50": [[{ id: "n-1" }]],
        "/v1/tasks?": [
          [{ id: "task-old" }],
          [{ id: "task-old" }],
          [{ id: "task-old" }, { id: "task-new", identifier: "SOK-9" }],
        ],
      },
      paths,
    ),
    stdout: { write: (value) => output.push(value) },
    options: { cursor: "n-1" },
    ...clock(),
  });
  assert.ok(
    paths.some(
      (path) =>
        path.startsWith("/v1/tasks?scope=workspace&limit=100") &&
        path.includes("unansweredMention=true"),
    ),
  );
  assert.ok(paths.every((path) => !path.includes("limit=1&")));
  assert.match(output.join(""), /mentioned in SOK-9\ncursor: n-1/);
});

test("a timed-out wait's --json error carries the cursor", () => {
  assert.deepEqual(
    buildJsonError("No change", new CliError("TIMEOUT", "No change", "evt-2")),
    { error: "No change", code: "TIMEOUT", cursor: "evt-2" },
  );
});
