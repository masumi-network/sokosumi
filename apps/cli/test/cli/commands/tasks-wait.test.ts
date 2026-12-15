import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoreHttpClient } from "../../../src/api/http-client.js";
import type { CommandOptions } from "../../../src/cli/commands/command-helpers.js";
import { runTasksWait } from "../../../src/cli/commands/tasks-wait.js";
import {
  buildJsonError,
  CliError,
  classifyError,
  EXIT_CODES,
} from "../../../src/cli/errors.js";

const TASK = "01a12fd2-9136-74bc-8c50-fe4bd659d4ae";
const EVENTS = `/v1/tasks/${TASK}/events`;

type Body = { data: unknown; meta?: unknown };

/**
 * Answers each GET from a queue per exact path (the last answer repeats).
 * A path with no answer hangs until the request's signal aborts.
 */
function scriptedClient(
  script: Record<string, Body[]>,
  paths: string[] = [],
): CoreHttpClient {
  const unexpected = async () => {
    throw new Error("Unexpected write");
  };
  return {
    get: <T>(path: string, signal?: AbortSignal) => {
      paths.push(path);
      const queue = script[path];
      if (!queue)
        return new Promise<T>((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        );
      return Promise.resolve(
        (queue.length > 1 ? queue.shift() : queue[0]) as T,
      );
    },
    post: unexpected,
    put: unexpected,
    patch: unexpected,
    delete: unexpected,
  };
}

const page = (data: unknown[], nextCursor?: string): Body => ({
  data,
  ...(nextCursor && { meta: { pagination: { nextCursor } } }),
});

/** Instant polls: the wait's own sleep, minus the clock. */
const noSleep = async () => undefined;

async function wait(
  client: CoreHttpClient,
  options: CommandOptions,
  json = true,
) {
  const output: string[] = [];
  await runTasksWait({
    client,
    stdout: { write: (value) => output.push(value) },
    json,
    options,
    sleep: noSleep,
  });
  return output.join("");
}

async function timesOut(client: CoreHttpClient, options: CommandOptions) {
  const output: string[] = [];
  let caught: (Error & { cursor?: string }) | undefined;
  await runTasksWait({
    client,
    stdout: { write: (value) => output.push(value) },
    options,
  }).catch((error: Error) => {
    caught = error;
  });
  assert.ok(caught, "the wait returned instead of timing out");
  assert.equal(classifyError(caught).exitCode, EXIT_CODES.TIMEOUT);
  assert.equal(output.join(""), "");
  return caught;
}

test("tasks wait --task reads the baseline in one request and returns the next event, projected", async () => {
  const paths: string[] = [];
  const output = await wait(
    scriptedClient(
      {
        [EVENTS]: [page([{ id: "evt-1" }, { id: "evt-2" }])],
        [`${EVENTS}?limit=100&cursor=evt-2`]: [
          page([]),
          page([
            {
              id: "evt-3",
              createdAt: "2026-12-15T10:00:00.000Z",
              comment: "Use the second option",
              agentName: "Claude Code",
              status: null,
              actor: { type: "user", user: { id: "u-1", name: "Andreas" } },
              authenticationUrl: "https://example.invalid/secret",
              taskId: TASK,
            },
          ]),
        ],
      },
      paths,
    ),
    { task: TASK },
  );
  assert.deepEqual(JSON.parse(output), {
    taskId: TASK,
    events: [
      {
        id: "evt-3",
        createdAt: "2026-12-15T10:00:00.000Z",
        status: null,
        comment: "Use the second option",
        agentName: "Claude Code",
        author: { type: "user", name: "Andreas" },
      },
    ],
    cursor: "evt-3",
  });
  assert.deepEqual(paths, [
    EVENTS,
    `${EVENTS}?limit=100&cursor=evt-2`,
    `${EVENTS}?limit=100&cursor=evt-2`,
  ]);
});

test("tasks wait --task follows every page of new events", async () => {
  const output = await wait(
    scriptedClient({
      [`${EVENTS}?limit=100&cursor=evt-2`]: [page([{ id: "evt-3" }], "evt-3")],
      [`${EVENTS}?limit=100&cursor=evt-3`]: [page([{ id: "evt-4" }])],
    }),
    { task: TASK, cursor: "evt-2" },
  );
  const result = JSON.parse(output);
  assert.deepEqual(
    result.events.map((event: { id: string }) => event.id),
    ["evt-3", "evt-4"],
  );
  assert.equal(result.cursor, "evt-4");
});

test("tasks wait times out with exit 8 and a resume command on the same Core and Workspace", async () => {
  const error = await timesOut(
    scriptedClient({ [`${EVENTS}?limit=100&cursor=evt-2`]: [page([])] }),
    {
      task: TASK,
      cursor: "evt-2",
      timeout: "50ms",
      preprod: true,
      "organization-slug": "acme",
    },
  );
  assert.equal(error.cursor, "evt-2");
  assert.match(
    error.message,
    new RegExp(
      `Resume with: sokosumi --preprod tasks wait --task '${TASK}' --organization-slug acme --timeout 50ms --cursor 'evt-2'$`,
    ),
  );
});

test("a read still running at the deadline ends the wait with exit 8", async () => {
  const started = Date.now();
  const error = await timesOut(scriptedClient({}), {
    task: TASK,
    cursor: "evt-2",
    timeout: "50ms",
    "api-url": "https://core.example",
  });
  assert.ok(Date.now() - started < 2_000);
  assert.match(
    error.message,
    /sokosumi --api-url 'https:\/\/core\.example' tasks wait .*--cursor 'evt-2'$/,
  );
});

test("a Task with no events still prints a nonempty cursor", async () => {
  const error = await timesOut(
    scriptedClient({
      [EVENTS]: [page([])],
      [`${EVENTS}?limit=100`]: [page([])],
    }),
    { task: TASK, timeout: "50ms" },
  );
  assert.equal(error.cursor, "start");
  assert.match(error.message, /--cursor 'start'$/);
});

test("a timeout before the baseline is read offers no cursor", async () => {
  const error = await timesOut(scriptedClient({}), {
    task: TASK,
    timeout: "50ms",
  });
  assert.equal(error.cursor, undefined);
  assert.match(error.message, /starting point was not read yet/);
});

test("tasks wait returns every notification newer than the watermark, across pages", async () => {
  const at = (minute: number) => `2026-12-15T10:0${minute}:00.000Z`;
  const output = await wait(
    scriptedClient({
      "/v1/notifications?limit=100": [
        page(
          [
            { id: "n-5", createdAt: at(5), kind: "TASK", messageKey: "K" },
            { id: "n-4", createdAt: at(4), kind: "TASK", messageKey: "K" },
          ],
          "n-4",
        ),
      ],
      "/v1/notifications?limit=100&cursor=n-4": [
        page([
          { id: "n-3", createdAt: at(3), kind: "TASK", messageKey: "K" },
          // The watermark row itself may be gone; anything not newer stops.
          { id: "n-1", createdAt: at(1), kind: "TASK", messageKey: "K" },
        ]),
      ],
      "/v1/tasks?scope=workspace&limit=100&unansweredMention=true": [page([])],
    }),
    { cursor: `${at(2)}_n-2` },
  );
  const result = JSON.parse(output);
  assert.deepEqual(
    result.notifications.map((item: { id: string }) => item.id),
    ["n-5", "n-4", "n-3"],
  );
  assert.deepEqual(Object.keys(result.notifications[0]).sort(), [
    "createdAt",
    "id",
    "kind",
    "messageKey",
    "referenceId",
  ]);
  assert.equal(result.cursor, `${at(5)}_n-5`);
});

test("tasks wait sees a new mention on any page of unanswered mentions", async () => {
  const output = await wait(
    scriptedClient({
      "/v1/notifications?limit=1": [page([])],
      "/v1/notifications?limit=100": [page([])],
      "/v1/tasks?scope=workspace&limit=100&unansweredMention=true": [
        page([{ id: "t-1" }], "t-1"),
      ],
      "/v1/tasks?scope=workspace&limit=100&unansweredMention=true&cursor=t-1": [
        page([{ id: "t-2" }]),
        page([{ id: "t-2" }, { id: "t-3", identifier: "SOK-9", name: "Q" }]),
      ],
    }),
    {},
    false,
  );
  assert.match(output, /mentioned in SOK-9 Q\ncursor: start\n$/);
});

test("a bad --timeout or inbox --cursor exits 2 before any request", async () => {
  for (const options of [
    { task: TASK, timeout: "ten" },
    { timeout: "0" },
    { cursor: "evt-2" },
  ]) {
    const paths: string[] = [];
    await assert.rejects(
      runTasksWait({
        client: scriptedClient({}, paths),
        stdout: { write: () => undefined },
        options,
      }),
      (error: Error) => classifyError(error).exitCode === EXIT_CODES.VALIDATION,
    );
    assert.deepEqual(paths, [], JSON.stringify(options));
  }
});

test("a timed-out wait's --json error carries the cursor", () => {
  assert.deepEqual(
    buildJsonError("No change", new CliError("TIMEOUT", "No change", "evt-2")),
    { error: "No change", code: "TIMEOUT", cursor: "evt-2" },
  );
});

test("notifications at the watermark's time count only with a later id", async () => {
  const at = "2026-12-15T10:00:00.000Z";
  const output = await wait(
    scriptedClient({
      "/v1/notifications?limit=100": [
        page([
          { id: "n-7", createdAt: at },
          { id: "n-6", createdAt: at },
          { id: "n-5", createdAt: at },
          { id: "n-4", createdAt: at },
        ]),
      ],
      "/v1/tasks?scope=workspace&limit=100&unansweredMention=true": [page([])],
    }),
    { cursor: `${at}_n-5` },
  );
  const result = JSON.parse(output);
  assert.deepEqual(
    result.notifications.map((item: { id: string }) => item.id),
    ["n-7", "n-6"],
  );
  assert.equal(result.cursor, `${at}_n-7`);
});

test("a timeout while reading mentions keeps the notification checkpoint already read", async () => {
  const at = "2026-12-15T10:00:00.000Z";
  // The mention read has no answer, so it hangs until the deadline.
  const error = await timesOut(
    scriptedClient({
      "/v1/notifications?limit=1": [page([{ id: "n-1", createdAt: at }])],
    }),
    { timeout: "50ms" },
  );
  assert.equal(error.cursor, `${at}_n-1`);
  assert.match(error.message, new RegExp(`--cursor '${at}_n-1'$`));
});

test("--timeout past 24h exits 2 instead of overflowing the timer", async () => {
  for (const timeout of ["25h", "2147483648ms", "999999999999999999999s"])
    await assert.rejects(
      runTasksWait({
        client: scriptedClient({}),
        stdout: { write: () => undefined },
        options: { task: TASK, timeout },
      }),
      (error: Error) => classifyError(error).exitCode === EXIT_CODES.VALIDATION,
    );
});

test("the resume command quotes the cursor and keeps --api-url over --preprod", async () => {
  const error = await timesOut(
    scriptedClient({
      [`${EVENTS}?limit=100&cursor=it%27s%3B+rm`]: [page([])],
    }),
    {
      task: TASK,
      cursor: "it's; rm",
      timeout: "50ms",
      preprod: true,
      "api-url": "https://core.example",
    },
  );
  assert.match(
    error.message,
    /Resume with: sokosumi --api-url 'https:\/\/core\.example' tasks wait .*--cursor 'it'\\''s; rm'$/,
  );
  assert.doesNotMatch(error.message, /--preprod/);
});
