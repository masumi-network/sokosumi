import { escapeMarkdownDisplayText } from "@/lib/utils/mention-parser";

interface ResultEvent {
  status?: string | null;
  comment?: string | null;
  createdAt: Date | string;
}

const time = (event: ResultEvent) => new Date(event.createdAt).getTime();

/**
 * A done Task's result: the comment it was marked Completed with, as Coworkers
 * and Soko Bots write it, or else the newest comment written before a person
 * marked it Completed. Dated when it was marked Completed.
 */
export function latestResult(
  events: readonly ResultEvent[],
): { comment: string; createdAt: string } | null {
  const done = events
    .filter((event) => event.status === "COMPLETED")
    .sort((a, b) => time(b) - time(a))[0];
  if (!done) return null;
  const comment = done.comment?.trim()
    ? done.comment
    : events
        .filter(
          (event) =>
            !event.status && event.comment?.trim() && time(event) <= time(done),
        )
        .sort((a, b) => time(b) - time(a))[0]?.comment;
  return comment
    ? { comment, createdAt: new Date(done.createdAt).toISOString() }
    : null;
}

export interface ScheduleRunResult {
  taskUrl: string;
  name: string;
  finishedAt: string;
  result: string;
}

// A closer repeats the opener's character, at least as often, with only spaces after it.
const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** Each `#` heading two levels deeper, so a result's titles sit under its run; fences stay as written and an open one is closed. */
function nestHeadings(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      if (fence) {
        const closer = FENCE_CLOSER.exec(line)?.[1];
        if (closer?.[0] === fence[0] && closer.length >= fence.length)
          fence = null;
        return line;
      }
      fence = FENCE_OPENER.exec(line)?.[1] ?? null;
      if (fence) return line;
      return line.replace(/^(#{1,4})(?=\s)/, "$1##");
    })
    .concat(fence ? [fence] : [])
    .join("\n");
}

/**
 * A Schedule's results as one Markdown Document: every run newest first under
 * its day and Task name, with a link to the Task. No title heading: the
 * Document page shows the file name.
 */
export function scheduleResultsMarkdown({
  openTaskLabel,
  formatDay,
  runs,
}: {
  openTaskLabel: string;
  formatDay: (iso: string) => string;
  runs: readonly ScheduleRunResult[];
}): string {
  const parts: string[] = [];
  const newestFirst = [...runs].sort((a, b) =>
    b.finishedAt.localeCompare(a.finishedAt),
  );
  for (const run of newestFirst) {
    parts.push(
      `## ${escapeMarkdownDisplayText(`${formatDay(run.finishedAt)} · ${run.name}`)}`,
      `[${openTaskLabel}](${run.taskUrl})`,
      nestHeadings(run.result.replace(/\r\n?/g, "\n").trim()),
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
