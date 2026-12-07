/**
 * A Project retro is a Markdown Document in Files, filed under the Project.
 * Its name carries the day it was written, so the Overview can find and date
 * it without a column of its own. The name stays English, like `Untitled.md`:
 * teammates reading in other languages must find the same files.
 */
const RETRO_NAME = /^Retro (\d{4}-\d{2}-\d{2})(?: \d+)?\.md$/;

export function retroFileName(dateKey: string, attempt: number): string {
  return attempt > 1 ? `Retro ${dateKey} ${attempt}.md` : `Retro ${dateKey}.md`;
}

/** The `YYYY-MM-DD` a retro was written on, or null for any other file. */
export function retroDateKey(fileName: string): string | null {
  return RETRO_NAME.exec(fileName)?.[1] ?? null;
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
