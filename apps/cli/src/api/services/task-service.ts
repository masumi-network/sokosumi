import type { CoreHttpClient } from "../http-client.js";
import { type AgentJob, parseAgentJob } from "../models/agent-job.js";
import { type ApiResponse, parseApiResponse } from "../models/api-response.js";
import {
  listResponse,
  nextCursor,
  requireId,
} from "../models/parse-helpers.js";
import { parseTask, type Task } from "../models/task.js";

const TASKS_PATH = "/v1/tasks";

interface FetchTasksOptions {
  q?: string;
  status?: string | readonly string[];
  scope?: string;
  coworkerId?: string;
  assigneeUserId?: string;
  projectId?: string;
  /** Only Tasks with this workspace tag. */
  workspaceTagId?: string;
  /** Only this Task's sub-tasks, in checklist order. */
  parentTaskId?: string;
  /** Core hides sub-tasks from the list unless asked. */
  includeSubtasks?: boolean;
  /** Tasks where a comment mentions the caller and they have not commented since. */
  unansweredMention?: boolean;
  sort?: string;
  /** Total Tasks to return; omitted fetches every page. */
  take?: number;
}

/** Core's MAX_PAGINATION_LIMIT. */
const PAGE_SIZE = 100;

export interface TaskFields {
  name?: string;
  description?: string | null;
  coworkerId?: string | null;
  assigneeUserId?: string;
  projectId?: string | null;
  priority?: string;
  /** The day the Task should be done by, YYYY-MM-DD. */
  dueOn?: string;
  /** Replaces the Task's workspace tags; Core returns 409 when `expectedWorkspaceTagIds` no longer matches. */
  workspaceTagIds?: string[];
  expectedWorkspaceTagIds?: string[];
}

interface CreateTaskData extends TaskFields {
  status?: string;
  /** Creates a sub-task of this Task, last unless `afterTaskId` is set. */
  parentTaskId?: string;
  afterTaskId?: string;
}

interface CreateTaskLinkData {
  toTaskId: string;
  relation: string;
  note?: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CreateTaskEventData {
  status?: string;
  comment?: string;
}

function values(input: string | readonly string[] | undefined): string[] {
  if (typeof input === "string") {
    return input
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  if (Array.isArray(input)) {
    return input
      .flatMap((entry) => entry.split(","))
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

function tasksPath(
  options: FetchTasksOptions,
  take: number,
  cursor?: string,
): string {
  const params = new URLSearchParams();
  if (options.q) params.set("q", String(options.q).trim());
  if (options.scope) params.set("scope", String(options.scope).trim());
  if (options.coworkerId)
    params.set("assigneeId", String(options.coworkerId).trim());
  // Core's cursorPaginationQuerySchema reads `limit`, not `take`.
  params.set("limit", String(take));
  if (options.projectId) params.set("projectId", options.projectId.trim());
  if (options.assigneeUserId)
    params.set("assigneeUserId", options.assigneeUserId.trim());
  if (options.workspaceTagId)
    params.set("workspaceTagId", options.workspaceTagId);
  if (options.parentTaskId) params.set("parentTaskId", options.parentTaskId);
  if (options.includeSubtasks) params.set("includeSubtasks", "true");
  if (options.unansweredMention) params.set("unansweredMention", "true");
  if (options.sort) params.set("sort", options.sort);
  for (const status of values(options.status)) params.append("status", status);
  if (cursor) params.set("cursor", cursor);
  return `${TASKS_PATH}?${params}`;
}

function taskPayload(data: TaskFields): Record<string, unknown> {
  const { coworkerId, ...rest } = data;
  const payload: Record<string, unknown> = Object.fromEntries(
    Object.entries(rest).filter(([, value]) => value !== undefined),
  );
  if (coworkerId !== undefined) payload.assigneeId = coworkerId;
  if (typeof payload.name === "string") payload.name = payload.name.trim();
  return payload;
}

export async function createTask(
  client: CoreHttpClient,
  data: CreateTaskData = {},
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; task: Task }> {
  const payload = taskPayload(data);
  const response = parseApiResponse(
    await client.post<unknown>(TASKS_PATH, payload, signal),
  );
  return { response, task: parseTask(response.data) };
}

interface MoveTaskData {
  /** A Task attaches or re-parents; null detaches; omitted keeps the parent. */
  parentTaskId?: string | null;
  /** The sibling to go after; null puts it first; omitted keeps the order, or puts it last under a new parent. */
  afterTaskId?: string | null;
}

/** Moves a Task in the sub-task tree: reorder, attach, re-parent, or detach. */
export async function moveTask(
  client: CoreHttpClient,
  taskId: string,
  data: MoveTaskData,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; task: Task }> {
  requireId(taskId, "taskId");
  const response = parseApiResponse(
    await client.post<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}/move`,
      Object.fromEntries(
        Object.entries(data).filter(([, value]) => value !== undefined),
      ),
      signal,
    ),
  );
  return { response, task: parseTask(response.data) };
}

export async function fetchTask(
  client: CoreHttpClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; task: Task }> {
  requireId(taskId, "taskId");
  const response = parseApiResponse(
    await client.get<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}`,
      signal,
    ),
  );
  return { response, task: parseTask(response.data) };
}

/**
 * Core resolves short identifiers such as SOK-12 only on GET /v1/tasks/:id,
 * so other Task routes get the UUID from that lookup first.
 */
export async function resolveTaskId(
  client: CoreHttpClient,
  ref: string,
  signal?: AbortSignal,
): Promise<string> {
  requireId(ref, "taskId");
  if (UUID_PATTERN.test(ref)) return ref;
  const { task } = await fetchTask(client, ref, signal);
  if (!task.id) throw new Error(`Task ${ref} has no id in Core's response`);
  return task.id;
}

export async function updateTask(
  client: CoreHttpClient,
  taskId: string,
  data: TaskFields,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; task: Task }> {
  requireId(taskId, "taskId");
  const response = parseApiResponse(
    await client.patch<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}`,
      taskPayload(data),
      signal,
    ),
  );
  return { response, task: parseTask(response.data) };
}

export async function fetchTaskLinks(
  client: CoreHttpClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown[]>; links: unknown[] }> {
  requireId(taskId, "taskId");
  const response = listResponse(
    parseApiResponse(
      await client.get<unknown>(
        `${TASKS_PATH}/${encodeURIComponent(taskId)}/links`,
        signal,
      ),
    ),
  );
  return { response, links: response.data };
}

export async function createTaskLink(
  client: CoreHttpClient,
  taskId: string,
  data: CreateTaskLinkData,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; link: unknown }> {
  requireId(taskId, "taskId");
  const response = parseApiResponse(
    await client.post<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}/links`,
      data,
      signal,
    ),
  );
  return { response, link: response.data };
}

export async function fetchTasks(
  client: CoreHttpClient,
  options: FetchTasksOptions = {},
  signal?: AbortSignal,
): Promise<{ tasks: Task[] }> {
  const tasks: Task[] = [];
  let cursor: string | undefined;
  for (;;) {
    const remaining =
      options.take === undefined ? PAGE_SIZE : options.take - tasks.length;
    const response = listResponse(
      parseApiResponse(
        await client.get<unknown>(
          tasksPath(options, Math.min(remaining, PAGE_SIZE), cursor),
          signal,
        ),
      ),
    );
    tasks.push(...response.data.map(parseTask));
    const next = nextCursor(response);
    if (!next || next === cursor) break;
    if (options.take !== undefined && tasks.length >= options.take) break;
    cursor = next;
  }
  return {
    tasks: options.take === undefined ? tasks : tasks.slice(0, options.take),
  };
}

export async function fetchTaskJobs(
  client: CoreHttpClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown[]>; jobs: AgentJob[] }> {
  requireId(taskId, "taskId");
  const response = listResponse(
    parseApiResponse(
      await client.get<unknown>(
        `${TASKS_PATH}/${encodeURIComponent(taskId)}/jobs`,
        signal,
      ),
    ),
  );
  return { response, jobs: response.data.map(parseAgentJob) };
}

export async function fetchTaskEvents(
  client: CoreHttpClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown[]>; events: unknown[] }> {
  requireId(taskId, "taskId");

  const events: unknown[] = [];
  let cursor: string | undefined;
  let lastResponse: ApiResponse<unknown[]> | undefined;

  for (;;) {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const path = `${TASKS_PATH}/${encodeURIComponent(taskId)}/events?${params}`;
    const response = listResponse(
      parseApiResponse(await client.get<unknown>(path, signal)),
    );
    lastResponse = response;
    events.push(...response.data);

    const pagination =
      response.meta?.pagination &&
      typeof response.meta.pagination === "object" &&
      !Array.isArray(response.meta.pagination)
        ? (response.meta.pagination as Record<string, unknown>)
        : null;
    const next =
      typeof pagination?.nextCursor === "string" && pagination.nextCursor
        ? pagination.nextCursor
        : null;
    if (!next || next === cursor) break;
    cursor = next;
  }

  return {
    response: { ...(lastResponse ?? { data: [] }), data: events },
    events,
  };
}

export async function createTaskEvent(
  client: CoreHttpClient,
  taskId: string,
  data: CreateTaskEventData = {},
  signal?: AbortSignal,
): Promise<{ response: ApiResponse<unknown>; event: unknown }> {
  requireId(taskId, "taskId");
  const payload = { ...data };
  if (typeof payload.comment === "string")
    payload.comment = payload.comment.trim();
  const response = parseApiResponse(
    await client.post<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}/events`,
      payload,
      signal,
    ),
  );
  return { response, event: response.data };
}

export async function deleteTaskLink(
  client: CoreHttpClient,
  taskId: string,
  linkId: string,
  signal?: AbortSignal,
): Promise<void> {
  requireId(taskId, "taskId");
  requireId(linkId, "linkId");
  await client.delete<unknown>(
    `${TASKS_PATH}/${encodeURIComponent(taskId)}/links/${encodeURIComponent(linkId)}`,
    undefined,
    signal,
  );
}

export async function archiveTask(
  client: CoreHttpClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<{ task: Task }> {
  requireId(taskId, "taskId");
  const response = parseApiResponse(
    await client.delete<unknown>(
      `${TASKS_PATH}/${encodeURIComponent(taskId)}`,
      undefined,
      signal,
    ),
  );
  return { task: parseTask(response.data) };
}
