import { markdownLanguage } from "@codemirror/lang-markdown";

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;

function isoDay(day: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** The date in the title moves to `today`; a title without one gets it added. */
export function nextEditionTitle(title: string, today: Date): string {
  const day = isoDay(today);
  return ISO_DATE.test(title)
    ? title.replace(ISO_DATE, day)
    : `${title.trim()} ${day}`;
}

const indentOf = (line: string) => line.length - line.replace(/^ +/, "").length;

/**
 * The next edition's text: each ticked to-do's own line stays behind in this
 * edition. What sits under it (open sub-to-dos, notes) carries over, moved up
 * to the ticked item's place. Read with the editor's Markdown parser, so
 * to-dos in code blocks stay text and numbered to-dos count too. Never empty:
 * Files does not store a zero-byte file.
 */
export function nextEditionText(text: string): string {
  const lines = text.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const lineAt = (pos: number) => {
    let i = 0;
    while (i + 1 < starts.length && starts[i + 1]! <= pos) i++;
    return i;
  };
  const dropped = new Set<number>();
  const dedent = lines.map(() => 0);

  markdownLanguage.parser.parse(text).iterate({
    enter(node) {
      if (node.name !== "ListItem") return;
      const marker = node.node.getChild("Task")?.getChild("TaskMarker");
      if (!marker || !/x/i.test(text.slice(marker.from, marker.to))) return;
      const first = lineAt(node.from);
      const last = lineAt(node.to - 1);
      dropped.add(first);
      const children = lines
        .slice(first + 1, last + 1)
        .filter((l) => l.trim() !== "")
        .map(indentOf);
      if (children.length === 0) return;
      const itemIndent = node.from - starts[first]!;
      const shift = Math.max(0, Math.min(...children) - itemIndent);
      for (let i = first + 1; i <= last; i++) dedent[i]! += shift;
    },
  });

  const kept = lines.flatMap((line, i) =>
    dropped.has(i) ? [] : [line.slice(Math.min(dedent[i]!, indentOf(line)))],
  );
  return kept.join("\n") || "\n";
}
