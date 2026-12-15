import type { CoreHttpClient } from "../../api/http-client.js";
import { parseApiResponse } from "../../api/models/api-response.js";
import { listResponse } from "../../api/models/parse-helpers.js";
import type { Task } from "../../api/models/task.js";
import {
  fetchTaskEvents,
  fetchTasks,
  resolveTaskId,
} from "../../api/services/task-service.js";
import { CliError } from "../errors.js";
import {
  type CommandContext,
  type CommandOptions,
  optionString,
  record,
  truncate,
  writeJson,
  writeText,
} from "./command-helpers.js";

const POLL_MS = 10_000;
const DEFAULT_TIMEOUT = "10m";
const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 } as const;

export interface TasksWaitContext extends CommandContext {
  options?: CommandOptions;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** `90`, `90s`, `10m`, `1h` or `500ms`; a bare number is seconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+)(ms|s|m|h)?$/.exec(value.trim());
  const ms = match
    ? Number(match[1]) * UNIT_MS[(match[2] ?? "s") as keyof typeof UNIT_MS]
    : 0;
  if (!ms)
    throw new CliError(
      "VALIDATION",
      `--timeout must be a positive duration such as 90s, 10m or 1h, got ${value}`,
    );
  return ms;
}

interface Watcher {
  /** What is new since the last poll; empty when nothing changed. */
  poll(): Promise<Record<string, unknown[]>>;
  cursor(): string;
}

/** Every event on one Task after `cursor`, in order (Core lists them oldest first). */
async function taskWatcher(
  client: CoreHttpClient,
  taskId: string,
  cursor: string | undefined,
  signal?: AbortSignal,
): Promise<Watcher> {
  let last = cursor;
  if (last === undefined) {
    const { events } = await fetchTaskEvents(client, taskId, signal);
    const newest = events.at(-1);
    last = newest === undefined ? undefined : String(record(newest).id);
  }
  return {
    async poll() {
      const params = new URLSearchParams({ limit: "100" });
      if (last !== undefined) params.set("cursor", last);
      const { data } = listResponse(
        parseApiResponse(
          await client.get<unknown>(
            `/v1/tasks/${encodeURIComponent(taskId)}/events?${params}`,
            signal,
          ),
        ),
      );
      if (data.length) last = String(record(data.at(-1)).id);
      return data.length ? { events: data } : ({} as Record<string, unknown[]>);
    },
    cursor: () => last ?? "",
  };
}

async function latestNotifications(
  client: CoreHttpClient,
  limit: number,
  signal?: AbortSignal,
): Promise<unknown[]> {
  return listResponse(
    parseApiResponse(
      await client.get<unknown>(`/v1/notifications?limit=${limit}`, signal),
    ),
  ).data;
}

async function unansweredMentions(
  client: CoreHttpClient,
  signal?: AbortSignal,
): Promise<Task[]> {
  const { tasks } = await fetchTasks(
    client,
    { scope: "workspace", unansweredMention: true, take: 100 },
    signal,
  );
  return tasks.filter((task) => task.id);
}

/**
 * The caller's notifications newer than `cursor` (the newest notification id)
 * and Tasks that newly mention them. The cursor covers notifications only;
 * mentions are compared with the set unanswered when the wait started.
 */
async function inboxWatcher(
  client: CoreHttpClient,
  cursor: string | undefined,
  signal?: AbortSignal,
): Promise<Watcher> {
  let newest =
    cursor ??
    String(record((await latestNotifications(client, 1, signal))[0]).id ?? "");
  const mentioned = new Set(
    (await unansweredMentions(client, signal)).map((task) => task.id),
  );
  return {
    async poll() {
      // Core lists notifications newest first; stop at the last one seen.
      const page = await latestNotifications(client, 50, signal);
      const seen = page.findIndex((item) => record(item).id === newest);
      const notifications = seen === -1 ? page : page.slice(0, seen);
      if (notifications.length) newest = String(record(page[0]).id);
      const mentions = (await unansweredMentions(client, signal)).filter(
        (task) => !mentioned.has(task.id),
      );
      for (const task of mentions) mentioned.add(task.id);
      return {
        ...(notifications.length && { notifications }),
        ...(mentions.length && { mentionedTasks: mentions }),
      };
    },
    cursor: () => newest,
  };
}

function printChange(
  stdout: CommandContext["stdout"],
  change: Record<string, unknown[]>,
  cursor: string,
): void {
  const lines: string[] = [];
  for (const raw of change.events ?? []) {
    const event = record(raw);
    lines.push(
      `event ${String(event.id)}${event.status ? ` status: ${String(event.status)}` : ""}`,
    );
    if (event.comment) lines.push(`  ${truncate(event.comment, 220)}`);
  }
  for (const raw of change.notifications ?? []) {
    const item = record(raw);
    lines.push(
      `notification ${String(item.id)} ${String(item.kind ?? "")} ${String(item.messageKey ?? "")}`.trimEnd(),
    );
  }
  for (const raw of change.mentionedTasks ?? []) {
    const task = record(raw);
    lines.push(
      `mentioned in ${String(task.identifier || task.id)} ${String(task.name ?? "")}`.trimEnd(),
    );
  }
  lines.push(`cursor: ${cursor}`);
  writeText(stdout, lines);
}

/**
 * Blocks until something changes, polling existing reads: with `--task`, that
 * Task's events; without it, the caller's notifications and unanswered
 * mentions. Any author counts, the caller's own writes included.
 */
export async function runTasksWait({
  client,
  stdout,
  json = false,
  signal,
  options,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}: TasksWaitContext): Promise<void> {
  const timeout = optionString(options, "timeout") ?? DEFAULT_TIMEOUT;
  const deadline = now() + parseDuration(timeout);
  const taskRef = optionString(options, "task");
  const cursor = optionString(options, "cursor");
  const taskId = taskRef && (await resolveTaskId(client, taskRef, signal));
  const watcher = taskId
    ? await taskWatcher(client, taskId, cursor, signal)
    : await inboxWatcher(client, cursor, signal);
  for (;;) {
    const change = await watcher.poll();
    if (Object.keys(change).length) {
      if (json)
        writeJson(stdout, {
          ...(taskId && { taskId }),
          ...change,
          cursor: watcher.cursor(),
        });
      else printChange(stdout, change, watcher.cursor());
      return;
    }
    const left = deadline - now();
    if (left <= 0) {
      const task = taskRef ? ` --task ${taskRef}` : "";
      throw new CliError(
        "TIMEOUT",
        `No change within ${timeout}. Resume with: sokosumi tasks wait${task} --cursor ${watcher.cursor()}`,
        watcher.cursor(),
      );
    }
    await sleep(Math.min(POLL_MS, left));
  }
}
