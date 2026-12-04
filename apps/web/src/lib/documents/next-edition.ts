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

const TICKED = /^(\s*)[-*+] \[[xX]\]\s/;
const indent = (line: string) => /^\s*/.exec(line)![0].length;

/**
 * The next edition's text: ticked to-dos, and whatever is indented under
 * them, stay behind in this edition. Everything else carries over.
 */
export function nextEditionText(text: string): string {
  const out: string[] = [];
  let fence = false;
  let dropUnder: number | null = null;
  for (const line of text.split("\n")) {
    if (dropUnder !== null) {
      if (line.trim() !== "" && indent(line) > dropUnder) continue;
      dropUnder = null;
    }
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const ticked = fence ? null : TICKED.exec(line);
    if (ticked) {
      dropUnder = ticked[1]!.length;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/**
 * The folders a Drive pathname (`drive/users/{id}/a/b/file.md`) sits in,
 * without the storage prefix, scope and owner: `["a", "b"]`.
 */
export function documentFolders(pathname: string): string[] {
  return pathname
    .replace(/^\/?drive\//, "")
    .split("/")
    .slice(2, -1);
}
