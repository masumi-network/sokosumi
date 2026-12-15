import { readFile } from "node:fs/promises";
import type { Task } from "../../api/models/task.js";
import {
  fetchPersonalWorkspaceAccess,
  verifyPersonalWorkspace,
} from "../../api/services/personal-workspace-service.js";
import {
  archiveTask,
  createTask,
  createTaskEvent,
  createTaskLink,
  deleteTaskLink,
  fetchTask,
  fetchTaskEvents,
  fetchTaskJobs,
  fetchTaskLinks,
  fetchTasks,
  moveTask,
  resolveTaskId,
  type TaskFields,
  updateTask,
} from "../../api/services/task-service.js";
import { fetchUserIdentity } from "../../api/services/user-identity-service.js";
import {
  normalizeLabelName,
  resolveLabelIds,
  resolveOrganizationId,
} from "../../api/services/workspace-label-service.js";
import { CliError, classifyError } from "../errors.js";
import {
  asArray,
  type CommandContext,
  type CommandOptions,
  formatDate,
  option,
  optionBoolean,
  optionString,
  parsePositiveInteger,
  record,
  truncate,
  validateChoice,
  writeJson,
  writeText,
} from "./command-helpers.js";
import { runTasksWait } from "./tasks-wait.js";

const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;
const LINK_RELATIONS = [
  "related",
  "blocks",
  "blocked_by",
  "duplicate",
] as const;

/** Core refuses these link writes: a parent is now a sub-task's parent. */
const SUBTASK_RELATIONS = ["parent", "child"];

/**
 * The link relation from --relation. A link write with parent or child points
 * to `tasks move`; `tasks unlink` still selects them, to delete a leftover one.
 */
function linkRelation(
  options: CommandOptions | undefined,
  command: string,
): string | undefined {
  if (command === "unlink")
    return validateChoice(
      option(options, "relation"),
      [...LINK_RELATIONS, ...SUBTASK_RELATIONS],
      "--relation",
    );
  const raw = optionString(options, "relation")?.trim().toLowerCase();
  if (raw !== undefined && SUBTASK_RELATIONS.includes(raw))
    throw new Error(
      "Parent links are now sub-tasks. Use `tasks move TASK_ID --parent PARENT_ID` to set a parent, or `tasks move TASK_ID --detach` to remove it.",
    );
  return validateChoice(
    option(options, "relation"),
    LINK_RELATIONS,
    "--relation",
  );
}

/** A Task id option that, when given, must not be blank. */
function taskIdOption(
  options: CommandOptions | undefined,
  name: string,
): string | undefined {
  const value = optionString(options, name);
  if (value !== undefined && !value.trim())
    throw new Error(`--${name} needs a Task id`);
  return value;
}

const SORTS = ["createdAt", "updatedAt", "priority"];

const TASK_ID_COMMANDS = [
  "get",
  "events",
  "jobs",
  "comment",
  "update",
  "links",
  "link",
  "unlink",
  "relink",
  "archive",
  "subtasks",
  "move",
];

export interface TasksCommandContext extends CommandContext {
  subcommand?: string;
  positionalId?: string;
  options?: CommandOptions;
}

function taskRef(task: Record<string, unknown>): string {
  return String(task.identifier || task.id || "unknown");
}

/** POSIX single-quote so a pasted restore command cannot expand `$`, backticks, or `$(...)`. */
function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function taskRecoveryCommand(
  options: CommandOptions | undefined,
  ...args: string[]
): string[] {
  const parts = ["sokosumi"];
  if (optionBoolean(options, "preprod")) parts.push("--preprod");
  else {
    const apiUrl = optionString(options, "api-url");
    if (apiUrl !== undefined) parts.push("--api-url", shellSingleQuote(apiUrl));
  }
  const slug = optionString(options, "organization-slug");
  parts.push("tasks", ...args);
  if (slug !== undefined) parts.push("--organization-slug", slug);
  return parts;
}

/** Rebuild the failed `tasks link` with the same target and Workspace the relink used. */
function restoreLinkCommand(
  options: CommandOptions | undefined,
  id: string,
  relation: string,
  peerId: string,
  note: string | undefined,
): string {
  const parts = taskRecoveryCommand(
    options,
    "link",
    id,
    "--relation",
    shellSingleQuote(relation),
    "--to",
    peerId,
  );
  if (note !== undefined) parts.push("--note", shellSingleQuote(note));
  return parts.join(" ");
}

function taskAssignee(task: Record<string, unknown>): string {
  return String(
    task.coworkerName || task.coworkerId || task.assigneeUserId || "-",
  );
}

/**
 * The organization of the Workspace the Task is in now, or null for a
 * personal one. A moved Task keeps its billing `organizationId`, so labels
 * resolve through `workspace`.
 */
function taskWorkspaceOrganizationId(data: unknown): string | null {
  const workspace = record(data).workspace;
  const organizationId = record(workspace).organizationId;
  if (
    !workspace ||
    typeof workspace !== "object" ||
    (organizationId !== null && typeof organizationId !== "string")
  )
    throw new Error(
      "Core's Task response has no workspace to resolve labels in",
    );
  return organizationId;
}

/** The names given to a repeatable label flag; a blank one is a usage error. */
function labelNames(
  options: CommandOptions | undefined,
  flag: string,
): string[] {
  const names = asArray(option(options, flag));
  if (names.some((name) => !normalizeLabelName(name)))
    throw new CliError("VALIDATION", `--${flag} needs a name`);
  return names;
}

/**
 * The tag fields that add and remove labels on `task`. Core replaces the whole
 * set, so the current set goes along as expected: a concurrent tag change
 * fails with 409 instead of being lost.
 */
async function labelUpdate(
  client: CommandContext["client"],
  task: Task,
  taskData: unknown,
  add: readonly string[],
  remove: readonly string[],
  signal?: AbortSignal,
): Promise<Pick<TaskFields, "workspaceTagIds" | "expectedWorkspaceTagIds">> {
  const removeKeys = new Set(remove.map(normalizeLabelName));
  const added = add.length
    ? await resolveLabelIds(
        client,
        taskWorkspaceOrganizationId(taskData),
        add,
        { create: true },
        signal,
      )
    : [];
  return {
    workspaceTagIds: [
      ...new Set([
        ...task.workspaceTags
          .filter((tag) => !removeKeys.has(normalizeLabelName(tag.displayName)))
          .map((tag) => tag.id),
        ...added,
      ]),
    ],
    expectedWorkspaceTagIds: task.workspaceTags.map((tag) => tag.id),
  };
}

function taskLabels(task: Record<string, unknown>): string {
  return (Array.isArray(task.workspaceTags) ? task.workspaceTags : [])
    .map((tag) => String(record(tag).displayName))
    .join(", ");
}

function printTaskList(
  stdout: CommandContext["stdout"],
  tasks: readonly unknown[],
): void {
  if (!tasks.length) return writeText(stdout, ["No tasks found."]);
  const lines = ["Tasks"];
  for (const raw of tasks) {
    const task = record(raw);
    lines.push(
      `${String(task.name || task.identifier || task.id || "Unnamed Task")} [${taskRef(task)}]`,
    );
    lines.push(
      `  status: ${String(task.status || "unknown")} | assignee: ${taskAssignee(task)}`,
    );
    const labels = taskLabels(task);
    if (labels) lines.push(`  labels: ${labels}`);
    if (task.updatedAt)
      lines.push(`  updated: ${formatDate(task.updatedAt) || ""}`);
  }
  writeText(stdout, lines);
}
function printJobList(
  stdout: CommandContext["stdout"],
  jobs: readonly unknown[],
): void {
  if (!jobs.length) return writeText(stdout, ["No jobs found."]);
  const lines = ["Jobs"];
  for (const raw of jobs) {
    const job = record(raw);
    lines.push(
      `${String(job.name || job.id || "Unnamed Job")} [${String(job.id || "unknown")}]`,
    );
    lines.push(
      `  status: ${String(job.status || "unknown")} | agent: ${String(job.agentId || "-")}`,
    );
  }
  writeText(stdout, lines);
}

function printTask(
  stdout: CommandContext["stdout"],
  task: unknown,
  details: Record<string, unknown>,
): void {
  const value = record(task);
  const events = Array.isArray(details.events) ? details.events : [];
  writeText(stdout, [
    `Task ${taskRef(value)}`,
    value.identifier && value.id ? `id: ${String(value.id)}` : undefined,
    `status: ${String(value.status || "unknown")}`,
    value.priority ? `priority: ${String(value.priority)}` : undefined,
    `assignee: ${taskAssignee(value)}`,
    value.dueOn ? `due: ${String(value.dueOn)}` : undefined,
    taskLabels(value) ? `labels: ${taskLabels(value)}` : undefined,
    value.parentTaskId ? `parent: ${String(value.parentTaskId)}` : undefined,
    value.archivedAt
      ? `archived: ${formatDate(value.archivedAt) || String(value.archivedAt)}`
      : undefined,
    value.name ? `name: ${String(value.name)}` : undefined,
    value.description
      ? `description: ${truncate(value.description, 240)}`
      : undefined,
    value.totalCredits != null
      ? `credits: ${String(value.totalCredits)}`
      : undefined,
    Array.isArray(details.jobs) ? `jobs: ${details.jobs.length}` : undefined,
    Array.isArray(details.events)
      ? `events: ${details.events.length}`
      : undefined,
    events.length
      ? `latest event: ${truncate(record(events.at(-1)).comment || record(events.at(-1)).message || record(events.at(-1)).status || record(events.at(-1)).id, 160)}`
      : undefined,
    Array.isArray(details.detailsErrors) && details.detailsErrors.length
      ? `detail errors: ${details.detailsErrors.map((item) => String(record(item).resource)).join(", ")}`
      : undefined,
  ]);
}

function printEvents(
  stdout: CommandContext["stdout"],
  events: readonly unknown[],
): void {
  if (!events.length) return writeText(stdout, ["No events found."]);
  const lines = ["Events"];
  for (const raw of events) {
    const event = record(raw);
    lines.push(String(event.id || "(event)"));
    if (event.createdAt)
      lines.push(`  created: ${formatDate(event.createdAt) || ""}`);
    if (event.status) lines.push(`  status: ${String(event.status)}`);
    if (event.type) lines.push(`  type: ${String(event.type)}`);
    if (event.comment || event.message)
      lines.push(`  ${truncate(event.comment || event.message, 220)}`);
  }
  writeText(stdout, lines);
}

function printLinks(
  stdout: CommandContext["stdout"],
  links: readonly unknown[],
): void {
  if (!links.length) return writeText(stdout, ["No links found."]);
  const lines = ["Links"];
  for (const raw of links) {
    const link = record(raw);
    const peer = record(link.peerTask);
    lines.push(
      `${String(link.relation || "-")} ${String(peer.identifier || peer.id || "-")} ${String(peer.name || "")}`.trim(),
    );
    if (link.note) lines.push(`  ${truncate(link.note, 220)}`);
  }
  writeText(stdout, lines);
}

/** The single link from a Task's links that reaches `peerId`. */
function findLink(
  links: readonly unknown[],
  peerId: string,
  to: string,
  relation: string | undefined,
  ambiguousHint: string,
): Record<string, unknown> {
  const toPeer = links
    .map(record)
    .filter((link) => record(link.peerTask).id === peerId);
  const matches = relation
    ? toPeer.filter((link) => link.relation === relation)
    : toPeer;
  if (matches.length === 1) return matches[0];
  if (!matches.length)
    throw new Error(
      relation ? `No ${relation} link to ${to}` : `No link to ${to}`,
    );
  throw new Error(
    `${matches.length} links to ${to} (${matches.map((link) => String(link.relation)).join(", ")}); ${ambiguousHint}`,
  );
}

async function readDescription(
  options: CommandOptions | undefined,
): Promise<string | undefined> {
  const text = optionString(options, "description");
  const file = optionString(options, "description-file");
  if (text !== undefined && file !== undefined)
    throw new Error(
      "Pass either --description or --description-file, not both",
    );
  return file === undefined ? text : readFile(file, "utf8");
}

/** Fields shared by `tasks create` and `tasks update`. */
async function readTaskFields(
  options: CommandOptions | undefined,
): Promise<TaskFields> {
  const coworkerId = optionString(options, "coworker-id");
  const assigneeUserId = optionString(options, "assignee-user-id");
  if (coworkerId !== undefined && assigneeUserId !== undefined)
    throw new Error(
      "Pass either --coworker-id or --assignee-user-id, not both",
    );
  return {
    name: optionString(options, "name"),
    description: await readDescription(options),
    coworkerId,
    assigneeUserId,
    projectId: optionString(options, "project-id"),
    dueOn: optionString(options, "due"),
    priority: validateChoice(
      option(options, "priority"),
      PRIORITIES,
      "--priority",
    ),
  };
}

async function collectTaskDetails(
  client: CommandContext["client"],
  taskId: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const [eventsResult, jobsResult] = await Promise.allSettled([
    fetchTaskEvents(client, taskId, signal),
    fetchTaskJobs(client, taskId, signal),
  ]);
  const details: Record<string, unknown> = {};
  const errors: Record<string, string>[] = [];
  if (eventsResult.status === "fulfilled")
    details.events = eventsResult.value.events;
  else
    errors.push({
      resource: "events",
      message:
        eventsResult.reason instanceof Error
          ? eventsResult.reason.message
          : "fetch failed",
    });
  if (jobsResult.status === "fulfilled") details.jobs = jobsResult.value.jobs;
  else
    errors.push({
      resource: "jobs",
      message:
        jobsResult.reason instanceof Error
          ? jobsResult.reason.message
          : "fetch failed",
    });
  if (errors.length) details.detailsErrors = errors;
  return details;
}

export async function runTasksCommand({
  client,
  stdout,
  json = false,
  signal,
  subcommand,
  positionalId,
  options,
}: TasksCommandContext): Promise<void> {
  const command = subcommand || "list";
  if (command !== "update" && option(options, "remove-label") !== undefined)
    throw new CliError(
      "VALIDATION",
      "--remove-label works only with `tasks update`",
    );
  if (command === "list") {
    const parent = optionString(options, "parent");
    const limit = parsePositiveInteger(option(options, "limit"), "--limit");
    const sort = validateChoice(option(options, "sort"), SORTS, "--sort");
    // Core warns that updatedAt/priority order moves rows mid-page; draining
    // every page without a cap can skip or duplicate Tasks.
    if (limit === undefined && (sort === "updatedAt" || sort === "priority"))
      throw new Error(
        `--sort ${sort} needs --limit because Core's cursor can skip or duplicate rows while the list drains`,
      );
    const labels = labelNames(options, "label");
    // Core filters on one workspaceTagId.
    if (labels.length > 1)
      throw new CliError("VALIDATION", "tasks list takes one --label");
    const [workspaceTagId] = labels.length
      ? await resolveLabelIds(
          client,
          await resolveOrganizationId(
            client,
            optionString(options, "organization-slug"),
            signal,
          ),
          labels,
          { create: false },
          signal,
        )
      : [];
    const { tasks } = await fetchTasks(
      client,
      {
        q: optionString(options, "search"),
        status: optionString(options, "status"),
        scope: optionString(options, "scope"),
        coworkerId: optionString(options, "coworker-id"),
        assigneeUserId: optionString(options, "assignee-user-id"),
        projectId: optionString(options, "project-id"),
        workspaceTagId,
        parentTaskId: parent && (await resolveTaskId(client, parent, signal)),
        includeSubtasks: optionBoolean(options, "include-subtasks"),
        sort,
        take: limit,
      },
      signal,
    );
    if (json) writeJson(stdout, { tasks });
    else printTaskList(stdout, tasks);
    return;
  }
  if (command === "create") {
    const fields = await readTaskFields(options);
    if (!fields.description)
      throw new Error(
        "--description or --description-file is required for `tasks create`",
      );
    const personal = optionBoolean(options, "personal");
    if (
      personal &&
      (option(options, "organization-slug") !== undefined ||
        option(options, "organization-id") !== undefined ||
        option(options, "workspace-id") !== undefined)
    )
      throw new Error(
        "--personal cannot be combined with organization or Workspace flags",
      );
    const personalUser = personal
      ? await fetchUserIdentity(client, signal)
      : undefined;
    if (personal && !(await fetchPersonalWorkspaceAccess(client, signal)))
      throw new Error(
        "Personal Workspace is missing. Use coworkers register --personal or connect --personal first.",
      );
    const parent = taskIdOption(options, "parent");
    const after = taskIdOption(options, "after");
    if (after !== undefined && parent === undefined)
      throw new Error("--after needs --parent");
    const status = validateChoice(
      option(options, "status"),
      ["DRAFT", "READY"],
      "--status",
    );
    const parentTaskId =
      parent && (await resolveTaskId(client, parent, signal));
    const afterTaskId = after && (await resolveTaskId(client, after, signal));
    const labels = labelNames(options, "label");
    const created = await createTask(
      client,
      { ...fields, parentTaskId, afterTaskId, status },
      signal,
    );
    const { response } = created;
    let { task } = created;
    if (
      personalUser &&
      (record(response.data).ownerId !== personalUser.id ||
        record(response.data).organizationId !== null ||
        record(record(response.data).workspace).organizationId !== null)
    )
      throw new Error(
        `Task ${task.id ?? "(ID unavailable)"} creation did not confirm your personal Workspace. Creation may have succeeded. Inspect this Task before retrying.`,
      );
    if (personalUser) {
      try {
        await verifyPersonalWorkspace(
          client,
          String(record(record(response.data).workspace).id ?? ""),
          signal,
        );
      } catch {
        throw new Error(
          `Task ${task.id ?? "(ID unavailable)"} was created, but personal Workspace ownership could not be confirmed. Inspect this Task before retrying.`,
        );
      }
    }
    // Labels go on only after Core has accepted the Task: a missing name is
    // created for good, so a refused create must not leave one behind.
    if (labels.length) {
      const createdId = task.id;
      if (!createdId?.trim())
        throw new CliError(
          "API_ERROR",
          "Core returned no Task ID, so labels were not attached. Creation may have succeeded. Inspect your Tasks before retrying.",
        );
      try {
        ({ task } = await updateTask(
          client,
          createdId,
          await labelUpdate(client, task, response.data, labels, [], signal),
          signal,
        ));
      } catch (error) {
        const retry = taskRecoveryCommand(
          options,
          "update",
          /^[a-zA-Z0-9_-]+$/.test(createdId)
            ? createdId
            : shellSingleQuote(createdId),
        );
        for (const label of labels)
          retry.push("--label", shellSingleQuote(label));
        const message = `Task ${task.identifier ?? createdId} was created, but its labels were not attached: ${error instanceof Error ? error.message : String(error)}. Add them with: ${retry.join(" ")}`;
        const { code, status } = classifyError(error);
        if (status === undefined) throw new CliError(code, message);
        throw Object.assign(new Error(message, { cause: error }), {
          status,
          body: record(error).body,
        });
      }
    }
    const id = record(task).id;
    const details =
      typeof id === "string" && id
        ? await collectTaskDetails(client, id, signal)
        : {};
    if (json) writeJson(stdout, { task, ...details });
    else printTask(stdout, task, details);
    return;
  }
  if (command === "wait")
    return runTasksWait({ client, stdout, json, signal, options });
  if (!TASK_ID_COMMANDS.includes(command))
    throw new Error(`Unknown tasks subcommand: ${command}`);
  const ref = positionalId || optionString(options, "id");
  if (!ref) throw new Error(`task id is required for \`tasks ${command}\``);
  if (command === "get") {
    const { task } = await fetchTask(client, ref, signal);
    const details = task.id
      ? await collectTaskDetails(client, task.id, signal)
      : {};
    if (json) writeJson(stdout, { task, ...details });
    else printTask(stdout, task, details);
    return;
  }
  if (command === "events") {
    const id = await resolveTaskId(client, ref, signal);
    const { events } = await fetchTaskEvents(client, id, signal);
    if (json) writeJson(stdout, { events });
    else printEvents(stdout, events);
    return;
  }
  if (command === "jobs") {
    const id = await resolveTaskId(client, ref, signal);
    const { jobs } = await fetchTaskJobs(client, id, signal);
    if (json) writeJson(stdout, { jobs });
    else printJobList(stdout, jobs);
    return;
  }
  if (command === "comment") {
    const comment = optionString(options, "comment");
    const status = optionString(options, "status");
    if (!comment && !status)
      throw new Error("--comment or --status is required for `tasks comment`");
    const id = await resolveTaskId(client, ref, signal);
    const { event } = await createTaskEvent(
      client,
      id,
      { comment, status },
      signal,
    );
    if (json) writeJson(stdout, { event });
    else
      writeText(stdout, [
        `Created task event ${String(record(event).id || "")}`.trim(),
        status ? `status: ${status}` : undefined,
        comment ? `comment: ${truncate(comment, 220)}` : undefined,
      ]);
    return;
  }
  if (command === "update") {
    const fields = await readTaskFields(options);
    if (optionBoolean(options, "unassign")) {
      if (
        fields.coworkerId !== undefined ||
        fields.assigneeUserId !== undefined
      )
        throw new Error(
          "--unassign cannot be combined with --coworker-id or --assignee-user-id",
        );
      // Core treats any assignee field as a full replacement; null clears it.
      fields.coworkerId = null;
    }
    if (optionBoolean(options, "clear-project")) {
      if (fields.projectId !== undefined)
        throw new Error("--clear-project cannot be combined with --project-id");
      fields.projectId = null;
    }
    const addLabels = labelNames(options, "label");
    const removeLabels = labelNames(options, "remove-label");
    if (
      Object.values(fields).every((value) => value === undefined) &&
      !addLabels.length &&
      !removeLabels.length
    )
      throw new Error(
        "Pass at least one of --name, --description, --description-file, --priority, --project-id, --clear-project, --due, --coworker-id, --assignee-user-id, --unassign, --label, or --remove-label",
      );
    const removeKeys = new Set(removeLabels.map(normalizeLabelName));
    const both = addLabels.find((name) =>
      removeKeys.has(normalizeLabelName(name)),
    );
    if (both !== undefined)
      throw new CliError(
        "VALIDATION",
        `"${both}" is in both --label and --remove-label`,
      );
    const id = await resolveTaskId(client, ref, signal);
    if (addLabels.length || removeLabels.length) {
      // Core replaces the whole tag set, so send the current set as expected
      // and let a concurrent tag change fail with 409 instead of being lost.
      const { task: current, response } = await fetchTask(client, id, signal);
      Object.assign(
        fields,
        await labelUpdate(
          client,
          current,
          response.data,
          addLabels,
          removeLabels,
          signal,
        ),
      );
    }
    const { task } = await updateTask(client, id, fields, signal);
    if (json) writeJson(stdout, { task });
    else printTask(stdout, task, {});
    return;
  }
  if (command === "subtasks") {
    const id = await resolveTaskId(client, ref, signal);
    const { tasks } = await fetchTasks(client, { parentTaskId: id }, signal);
    if (json) writeJson(stdout, { tasks });
    else printTaskList(stdout, tasks);
    return;
  }
  if (command === "move") {
    const parent = taskIdOption(options, "parent");
    const detach = optionBoolean(options, "detach");
    const after = taskIdOption(options, "after");
    const first = optionBoolean(options, "first");
    if (parent !== undefined && detach)
      throw new Error("Pass either --parent TASK_ID or --detach, not both");
    if (after !== undefined && first)
      throw new Error("Pass either --after SIBLING_ID or --first, not both");
    if (detach && (after !== undefined || first))
      throw new Error("--detach takes no --after or --first");
    // Without a new parent, the move only reorders, so it needs a position.
    if (parent === undefined && !detach && after === undefined && !first)
      throw new Error(
        "Pass --parent TASK_ID, --detach, or a position: --after SIBLING_ID or --first",
      );
    const { task } = await moveTask(
      client,
      await resolveTaskId(client, ref, signal),
      {
        parentTaskId: detach
          ? null
          : parent && (await resolveTaskId(client, parent, signal)),
        afterTaskId: first
          ? null
          : after && (await resolveTaskId(client, after, signal)),
      },
      signal,
    );
    if (json) writeJson(stdout, { task });
    else printTask(stdout, task, {});
    return;
  }
  if (command === "links") {
    const id = await resolveTaskId(client, ref, signal);
    const { links } = await fetchTaskLinks(client, id, signal);
    if (json) writeJson(stdout, { links });
    else printLinks(stdout, links);
    return;
  }
  if (command === "link") {
    const to = optionString(options, "to");
    if (!to) throw new Error("--to is required for `tasks link`");
    const relation = linkRelation(options, command);
    if (!relation)
      throw new Error(
        `--relation must be one of: ${LINK_RELATIONS.join(", ")}`,
      );
    const { link } = await createTaskLink(
      client,
      await resolveTaskId(client, ref, signal),
      {
        toTaskId: await resolveTaskId(client, to, signal),
        relation,
        note: optionString(options, "note"),
      },
      signal,
    );
    if (json) writeJson(stdout, { link });
    else printLinks(stdout, [link]);
    return;
  }
  if (command === "archive") {
    const { task } = await archiveTask(
      client,
      await resolveTaskId(client, ref, signal),
      signal,
    );
    if (json) writeJson(stdout, { task });
    else printTask(stdout, task, {});
    return;
  }
  // unlink and relink act on the one existing link between TASK_ID and --to.
  const to = optionString(options, "to");
  if (!to) throw new Error(`--to is required for \`tasks ${command}\``);
  const relation = linkRelation(options, command);
  if (command === "relink" && !relation)
    throw new Error(`--relation must be one of: ${LINK_RELATIONS.join(", ")}`);
  const id = await resolveTaskId(client, ref, signal);
  const peerId = await resolveTaskId(client, to, signal);
  const { links } = await fetchTaskLinks(client, id, signal);
  const existing =
    command === "unlink"
      ? findLink(links, peerId, to, relation, "pass --relation")
      : findLink(links, peerId, to, undefined, "unlink the extra ones first");
  await deleteTaskLink(client, id, String(existing.id), signal);
  if (command === "unlink") {
    if (json) writeJson(stdout, { deleted: existing });
    else
      writeText(stdout, [`Removed ${String(existing.relation)} link to ${to}`]);
    return;
  }
  // Core's link PATCH cannot reverse a link's direction, so relink recreates it.
  const oldNote = typeof existing.note === "string" ? existing.note : undefined;
  const note = optionString(options, "note") ?? oldNote;
  try {
    const { link } = await createTaskLink(
      client,
      id,
      { toTaskId: peerId, relation: String(relation), note },
      signal,
    );
    if (json) writeJson(stdout, { link });
    else printLinks(stdout, [link]);
  } catch (error) {
    const oldRelation = String(existing.relation);
    // Core refuses a new parent or child link, and a move is not the same
    // as the old link, so there is no command to give back.
    const restore = SUBTASK_RELATIONS.includes(oldRelation)
      ? `The old ${oldRelation} link cannot be recreated as a link.`
      : `Restore it with: ${restoreLinkCommand(options, id, oldRelation, peerId, oldNote)}`;
    throw new Error(
      `Removed the ${oldRelation} link but could not create the ${String(relation)} link: ${error instanceof Error ? error.message : String(error)}. ${restore}`,
    );
  }
}
