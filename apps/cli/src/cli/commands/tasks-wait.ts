import type { CoreHttpClient } from "../../api/http-client.js";
import { parseApiResponse } from "../../api/models/api-response.js";
import {
  asRecord,
  listResponse,
  nextCursor,
} from "../../api/models/parse-helpers.js";
import { fetchTasks, resolveTaskId } from "../../api/services/task-service.js";
import { CliError } from "../errors.js";
import {
  type CommandContext,
  type CommandOptions,
  optionString,
  shellSingleQuote,
  targetFlags,
  truncate,
  writeJson,
  writeText,
} from "./command-helpers.js";

const POLL_MS = 10_000;
const DEFAULT_TIMEOUT = "10m";
const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 } as const;
/** Far below Node's timer limit (about 24.8 days), which fires at once past it. */
const MAX_TIMEOUT_MS = 24 * 3_600_000;
/** The cursor before anything was seen: every item counts as new. */
const START = "start";

export interface TasksWaitContext extends CommandContext {
  options?: CommandOptions;
  /** Rejects when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** `90`, `90s`, `10m`, `1h` or `500ms`; a bare number is seconds. */
function durationMs(value: string): number {
  const match = /^(\d+)(ms|s|m|h)?$/.exec(value.trim());
  const ms = match
    ? Number(match[1]) * UNIT_MS[(match[2] ?? "s") as keyof typeof UNIT_MS]
    : 0;
  if (!ms || ms > MAX_TIMEOUT_MS)
    throw new CliError(
      "VALIDATION",
      `--timeout must be a duration from 1ms to 24h such as 90s, 10m or 1h, got ${value}`,
    );
  return ms;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

type Item = Record<string, unknown>;

interface Change {
  events?: Item[];
  notifications?: Item[];
  mentionedTasks?: Item[];
}

interface Watcher {
  /** Reads the starting point. The cursor holds whatever part of it was read. */
  init(signal: AbortSignal): Promise<void>;
  /** What is new since the last poll; null when nothing changed. */
  poll(signal: AbortSignal): Promise<Change | null>;
  /** Undefined until the starting point is read; then never empty (`start` when nothing was there). */
  cursor(): string | undefined;
}

/** Every page of a cursor-paged list, from `path` on. */
async function readPages(
  client: CoreHttpClient,
  path: (cursor: string | undefined) => string,
  signal: AbortSignal,
  until: (item: Item) => boolean = () => false,
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  for (;;) {
    const response = listResponse(
      parseApiResponse(await client.get<unknown>(path(cursor), signal)),
    );
    for (const item of response.data.map(asRecord)) {
      if (until(item)) return items;
      items.push(item);
    }
    const next = nextCursor(response);
    if (!next || next === cursor) return items;
    cursor = next;
  }
}

/** One Task's events after the cursor. Core lists them oldest first. */
function taskWatcher(
  client: CoreHttpClient,
  taskId: string,
  cursor: string | undefined,
): Watcher {
  const base = `/v1/tasks/${encodeURIComponent(taskId)}/events`;
  let last: string | undefined = cursor === START ? undefined : cursor;
  let started = cursor !== undefined;
  return {
    async init(signal) {
      if (started) return;
      // Without limit or cursor Core answers the whole list in one read, so no
      // event can slip in between pages. Core has no newest-first event read.
      const { data } = listResponse(
        parseApiResponse(await client.get<unknown>(base, signal)),
      );
      const newest = data.at(-1);
      last = newest === undefined ? undefined : String(asRecord(newest).id);
      started = true;
    },
    async poll(pollSignal) {
      const events = await readPages(
        client,
        (page) => {
          const params = new URLSearchParams({ limit: "100" });
          const from = page ?? last;
          if (from !== undefined) params.set("cursor", from);
          return `${base}?${params}`;
        },
        pollSignal,
      );
      if (!events.length) return null;
      last = String(events.at(-1)?.id);
      return { events: events.map(projectEvent) };
    },
    cursor: () => (started ? (last ?? START) : undefined),
  };
}

interface Watermark {
  createdAt: string;
  id: string;
}

function parseWatermark(cursor: string): Watermark | null {
  if (cursor === START) return null;
  const split = cursor.indexOf("_");
  const createdAt = cursor.slice(0, split);
  if (split < 1 || Number.isNaN(Date.parse(createdAt)))
    throw new CliError(
      "VALIDATION",
      `--cursor ${cursor} is not a cursor this wait printed`,
    );
  return { createdAt, id: cursor.slice(split + 1) };
}

function watermarkOf(item: Item): Watermark {
  return { createdAt: String(item.createdAt), id: String(item.id) };
}

/** Core orders notifications by createdAt, then id, both descending. */
function isNewer(item: Item, mark: Watermark | null): boolean {
  if (mark === null) return true;
  const createdAt = String(item.createdAt);
  return (
    createdAt > mark.createdAt ||
    (createdAt === mark.createdAt && String(item.id) > mark.id)
  );
}

async function unansweredMentions(
  client: CoreHttpClient,
  signal: AbortSignal,
): Promise<Item[]> {
  const { tasks } = await fetchTasks(
    client,
    { scope: "workspace", unansweredMention: true },
    signal,
  );
  return tasks.filter((task) => task.id).map((task) => ({ ...task }));
}

/**
 * The caller's notifications after the watermark (createdAt and id of the
 * newest one seen, so it holds when that row is deleted) and Tasks that newly
 * mention them. Mentions compare with the set unanswered when the wait began.
 * That set is read page by page, so a mention made during that read can count
 * as already seen; the cursor carries notifications only.
 */
function inboxWatcher(
  client: CoreHttpClient,
  cursor: string | undefined,
): Watcher {
  let started = cursor !== undefined;
  let mark: Watermark | null =
    cursor === undefined ? null : parseWatermark(cursor);
  let mentioned: Set<unknown> | undefined;
  return {
    async init(signal) {
      if (!started) {
        const { data } = listResponse(
          parseApiResponse(
            await client.get<unknown>("/v1/notifications?limit=1", signal),
          ),
        );
        mark = data.length ? watermarkOf(asRecord(data[0])) : null;
        started = true;
      }
      mentioned = new Set(
        (await unansweredMentions(client, signal)).map((task) => task.id),
      );
    },
    async poll(pollSignal) {
      const notifications = await readPages(
        client,
        (page) =>
          `/v1/notifications?limit=100${page ? `&cursor=${encodeURIComponent(page)}` : ""}`,
        pollSignal,
        (item) => !isNewer(item, mark),
      );
      const seen = mentioned ?? new Set();
      const mentions = (await unansweredMentions(client, pollSignal)).filter(
        (task) => !seen.has(task.id),
      );
      for (const task of mentions) seen.add(task.id);
      if (notifications[0]) mark = watermarkOf(notifications[0]);
      if (!notifications.length && !mentions.length) return null;
      return {
        ...(notifications.length && {
          notifications: notifications.map(projectNotification),
        }),
        ...(mentions.length && { mentionedTasks: mentions.map(projectTask) }),
      };
    },
    cursor: () =>
      started ? (mark ? `${mark.createdAt}_${mark.id}` : START) : undefined,
  };
}

/** Only what an agent acts on; Core's full rows carry links and payloads. */
export function projectEvent(event: Item): Item {
  const actor = asRecord(event.actor);
  const type = typeof actor.type === "string" ? actor.type : null;
  return {
    id: event.id,
    createdAt: event.createdAt,
    status: event.status ?? null,
    comment: event.comment ?? null,
    agentName: event.agentName ?? null,
    author: type ? { type, name: asRecord(actor[type]).name ?? null } : null,
  };
}

export function eventByline(event: Item): string {
  const author = asRecord(event.author).name;
  if (!event.agentName) return author ? String(author) : "";
  return author
    ? `${author}, via ${event.agentName}`
    : `via ${event.agentName}`;
}

function projectNotification(item: Item): Item {
  return {
    id: item.id,
    createdAt: item.createdAt,
    kind: item.kind,
    messageKey: item.messageKey,
    referenceId: item.referenceId ?? null,
  };
}

function projectTask(task: Item): Item {
  return {
    id: task.id,
    identifier: task.identifier ?? null,
    name: task.name ?? null,
    status: task.status ?? null,
  };
}

function printChange(
  stdout: CommandContext["stdout"],
  change: Change,
  cursor: string,
): void {
  const lines: string[] = [];
  for (const event of change.events ?? []) {
    const author = eventByline(event);
    lines.push(
      `event ${String(event.id)}${event.status ? ` status: ${String(event.status)}` : ""}${author ? ` by ${String(author)}` : ""}`,
    );
    if (event.comment) lines.push(`  ${truncate(event.comment, 220)}`);
  }
  for (const item of change.notifications ?? [])
    lines.push(
      `notification ${String(item.id)} ${String(item.kind ?? "")} ${String(item.messageKey ?? "")}`.trimEnd(),
    );
  for (const task of change.mentionedTasks ?? [])
    lines.push(
      `mentioned in ${String(task.identifier || task.id)} ${String(task.name ?? "")}`.trimEnd(),
    );
  lines.push(`cursor: ${cursor}`);
  writeText(stdout, lines);
}

/** The same wait, on the same Core and Workspace, from `cursor`. */
function resumeCommand(
  options: CommandOptions | undefined,
  cursor: string,
): string {
  const parts = ["sokosumi", ...targetFlags(options), "tasks", "wait"];
  const task = optionString(options, "task");
  if (task !== undefined) parts.push("--task", shellSingleQuote(task));
  const slug = optionString(options, "organization-slug");
  if (slug !== undefined) parts.push("--organization-slug", slug);
  const timeout = optionString(options, "timeout");
  if (timeout !== undefined) parts.push("--timeout", timeout);
  parts.push("--cursor", shellSingleQuote(cursor));
  return parts.join(" ");
}

/**
 * Blocks until something changes, polling existing reads: with `--task`, that
 * Task's events; without it, the caller's notifications and unanswered
 * mentions. Any author counts, the caller's own writes included. Every read
 * and sleep shares one deadline, so a slow read cannot outlast `--timeout`.
 */
export async function runTasksWait({
  client,
  stdout,
  json = false,
  signal,
  options,
  sleep = abortableSleep,
}: TasksWaitContext): Promise<void> {
  const timeout = optionString(options, "timeout") ?? DEFAULT_TIMEOUT;
  const deadline = AbortSignal.timeout(durationMs(timeout));
  const waitSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const taskRef = optionString(options, "task");
  const cursor = optionString(options, "cursor");
  if (cursor !== undefined && !taskRef) parseWatermark(cursor);
  let watcher: Watcher | undefined;
  try {
    const taskId =
      taskRef && (await resolveTaskId(client, taskRef, waitSignal));
    watcher = taskId
      ? taskWatcher(client, taskId, cursor)
      : inboxWatcher(client, cursor);
    await watcher.init(waitSignal);
    for (;;) {
      const change = await watcher.poll(waitSignal);
      if (change) {
        if (json)
          writeJson(stdout, {
            ...(taskId && { taskId }),
            ...change,
            cursor: watcher.cursor(),
          });
        else printChange(stdout, change, watcher.cursor() ?? START);
        return;
      }
      await sleep(POLL_MS, waitSignal);
    }
  } catch (error) {
    if (!deadline.aborted || signal?.aborted) throw error;
    const resume = watcher?.cursor() ?? cursor;
    throw new CliError(
      "TIMEOUT",
      resume === undefined
        ? `No change within ${timeout}, and the starting point was not read yet. Run the wait again, with a longer --timeout.`
        : `No change within ${timeout}. Resume with: ${resumeCommand(options, resume)}`,
      resume,
    );
  }
}
