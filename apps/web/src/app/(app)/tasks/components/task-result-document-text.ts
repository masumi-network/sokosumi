/**
 * `<Task name> (<identifier>).md`, without path separators and short enough to read in a Files row. The
 * identifier keeps two Tasks of the same name apart; a Task without one goes by its name. `copy` above 1
 * numbers the name when another file already holds it.
 */
export function taskResultDocumentName(
  title: string,
  identifier: string | null,
  copy = 1,
): string {
  const base = title
    .replace(/[\\/]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const name = base.slice(0, 120).trim() || "Result";
  const suffix = copy > 1 ? ` ${copy}` : "";
  return `${identifier ? `${name} (${identifier})` : name}${suffix}.md`;
}

/**
 * The result's headings one level deeper (`#` becomes `##`, `######` stays), so the Document title stays the
 * top heading. Lines inside fenced code blocks are left as written.
 */
export function demoteHeadings(markdown: string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      return fenced ? line : line.replace(/^(#{1,5}) /, "#$1 ");
    })
    .join("\n");
}
