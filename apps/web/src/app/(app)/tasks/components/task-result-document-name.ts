/**
 * `<Task name> (<identifier>).md`, without path separators and short enough to read in a Files row. The
 * identifier keeps two Tasks of the same name apart; a Task without one goes by its name.
 */
export function taskResultDocumentName(
  title: string,
  identifier: string | null,
): string {
  const base = title
    .replace(/[\\/]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const name = base.slice(0, 120).trim() || "Result";
  return identifier ? `${name} (${identifier}).md` : `${name}.md`;
}
