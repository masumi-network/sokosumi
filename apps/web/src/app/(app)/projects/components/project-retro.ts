/**
 * A Project retro is a Markdown Document in Files, filed under the Project.
 * Its name carries the day it was written, so the Overview can find and date
 * it without a column of its own. Core keys a file by its store and name
 * alone, so the name also carries the start of the Project's id: two Projects
 * writing a retro the same day must not meet the same name, even when their
 * names read alike. The Project's name is there for people browsing Files.
 * The words stay English, like `Untitled.md`, so teammates reading in other
 * languages find the same files.
 */
const RETRO_NAME = /^Retro (\d{4}-\d{2}-\d{2})(?: - .*)?\.md$/;
/** Room for the date, the id and a number inside Drive's name limit. */
const PROJECT_NAME_CHARS = 80;
/** A UUID's first block: unique enough among one workspace's Projects. */
const PROJECT_ID_CHARS = 8;

export function retroFileName(
  dateKey: string,
  projectName: string,
  projectId: string,
  attempt: number,
): string {
  // A slash would file it in a folder; control characters have no place in a name.
  const project = projectName
    .replace(/[\\/\p{Cc}]+/gu, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PROJECT_NAME_CHARS)
    .trim();
  const id = projectId.slice(0, PROJECT_ID_CHARS);
  const base = project
    ? `Retro ${dateKey} - ${project} ${id}`
    : `Retro ${dateKey} - ${id}`;
  return attempt > 1 ? `${base} (${attempt}).md` : `${base}.md`;
}

/** The `YYYY-MM-DD` a retro was written on, or null for any other file. */
export function retroDateKey(fileName: string): string | null {
  return RETRO_NAME.exec(fileName)?.[1] ?? null;
}

/**
 * The day a retro's name carries, as a Date to format in UTC. A calendar day
 * has no zone: read at local midnight and shown in another zone, it would
 * move a day.
 */
export function retroDate(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00Z`);
}

export interface RetroHeadings {
  title: string;
  wentWell: string;
  didNotGoWell: string;
  tryNext: string;
  tasks: string;
}

function bullets(answer: string): string {
  const lines = answer
    .split("\n")
    .map((line) => line.trim().replace(/^[-*]\s*/, ""))
    .filter(Boolean);
  return lines.length > 0 ? lines.map((line) => `- ${line}`).join("\n") : "-";
}

export function buildRetroMarkdown(input: {
  headings: RetroHeadings;
  wentWell: string;
  didNotGoWell: string;
  tryNext: string;
  tasks: { name: string; failed: boolean }[];
  failedLabel?: string;
}): string {
  const { headings } = input;
  const sections = [
    `# ${headings.title}`,
    `## ${headings.wentWell}\n\n${bullets(input.wentWell)}`,
    `## ${headings.didNotGoWell}\n\n${bullets(input.didNotGoWell)}`,
    `## ${headings.tryNext}\n\n${bullets(input.tryNext)}`,
  ];
  if (input.tasks.length > 0) {
    const list = input.tasks
      .map(({ name, failed }) =>
        failed && input.failedLabel
          ? `- ${name} (${input.failedLabel})`
          : `- ${name}`,
      )
      .join("\n");
    sections.push(`## ${headings.tasks}\n\n${list}`);
  }
  return `${sections.join("\n\n")}\n`;
}
