import { escapeMarkdownDisplayText } from "@/lib/utils/mention-parser";

type ResultActor =
  | { type: "user"; user: { name: string } }
  | { type: "coworker"; coworker: { name: string } }
  | { type: "sokoBot"; sokoBot: { name: string | null } };

interface ResultEvent {
  status?: string | null;
  comment?: string | null;
  createdAt: Date | string;
  actor?: ResultActor | null;
}

function actorName(actor: ResultActor | null | undefined): string | null {
  if (!actor) return null;
  if (actor.type === "user") return actor.user.name;
  if (actor.type === "coworker") return actor.coworker.name;
  return actor.sokoBot.name;
}

/** A Task's result is its newest done comment, as the Task page shows it, and who wrote it. */
export function latestResult(
  events: readonly ResultEvent[],
): { comment: string; createdAt: string; by: string | null } | null {
  let latest: ResultEvent | null = null;
  for (const event of events) {
    if (event.status !== "COMPLETED" || !event.comment?.trim()) continue;
    if (
      !latest ||
      new Date(event.createdAt).getTime() >=
        new Date(latest.createdAt).getTime()
    )
      latest = event;
  }
  return latest?.comment
    ? {
        comment: latest.comment,
        createdAt: new Date(latest.createdAt).toISOString(),
        by: actorName(latest.actor),
      }
    : null;
}

export interface ScheduleRunResult {
  taskUrl: string;
  name: string;
  finishedAt: string;
  by: string | null;
  result: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Each `#` heading two levels deeper, so a result's titles sit under its run; fences stay as written and an open one is closed. */
function nestHeadings(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (fence) {
        if (marker?.[0] === fence[0] && marker.length >= fence.length)
          fence = null;
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line.replace(/^(#{1,4})(?=\s)/, "$1##");
    })
    .concat(fence ? [fence] : [])
    .join("\n");
}

/**
 * A Schedule's results as one Markdown Document: a link back to the
 * Schedule, then every run newest first under its day and Task name, with who
 * finished it and a link to the Task. No title heading: the Document page
 * shows the file name.
 */
export function scheduleResultsMarkdown({
  scheduleUrl,
  labels,
  formatDay,
  runs,
}: {
  scheduleUrl: string;
  labels: { openSchedule: string; openTask: string };
  formatDay: (iso: string) => string;
  runs: readonly ScheduleRunResult[];
}): string {
  const parts = [`[${labels.openSchedule}](${scheduleUrl})`];
  const newestFirst = [...runs].sort((a, b) =>
    b.finishedAt.localeCompare(a.finishedAt),
  );
  for (const run of newestFirst) {
    const link = `[${labels.openTask}](${run.taskUrl})`;
    parts.push(
      `## ${escapeMarkdownDisplayText(`${formatDay(run.finishedAt)} · ${run.name}`)}`,
      run.by ? `${escapeMarkdownDisplayText(run.by)} · ${link}` : link,
      nestHeadings(run.result.trim()),
    );
  }
  return `${parts.join("\n\n")}\n`;
}

const NAME_MAX_LENGTH = 80;

/** A safe Files name from the translated title; `attempt` numbers a retry after a name clash. */
export function scheduleResultsFileName(
  title: string,
  attempt: number,
): string {
  const name = title
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX_LENGTH)
    .trim();
  return `${name}${attempt > 1 ? ` (${attempt})` : ""}.md`;
}
