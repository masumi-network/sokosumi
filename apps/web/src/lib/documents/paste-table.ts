const NUMBER = /^[-+(]?[$€£¥]?\s?\d[\d.,' ]*\s?[%)]?$/;
const DATE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/;

/** Tab-separated rows as spreadsheets copy them: quoted cells may hold tabs, `""` and line breaks. */
function parseTsv(text: string): string[][] {
  const cell = /"((?:[^"]|"")*)"(?=\t|\n|$)|[^\t\n]*/y;
  const rows: string[][] = [];
  let row: string[] = [];
  for (;;) {
    const m = cell.exec(text);
    if (!m) return rows;
    row.push(m[1] === undefined ? m[0] : m[1].replaceAll('""', '"'));
    const sep = text[cell.lastIndex];
    if (sep === undefined) {
      rows.push(row);
      return rows;
    }
    if (sep === "\n") {
      rows.push(row);
      row = [];
    }
    cell.lastIndex++;
  }
}

function markdownRow(cells: string[]): string {
  const text = cells.map((c) =>
    c.replace(/\s+/g, " ").replaceAll("|", "\\|").trim(),
  );
  return `| ${text.join(" | ")} |`;
}

/**
 * A spreadsheet range (Sheets, Excel, Numbers, a web table) as a Markdown
 * table, or null when the paste is not one rectangular range. The first row
 * is the header when the HTML marks it, or when every cell in it is text;
 * otherwise the header stays empty so no pasted row is lost to it.
 */
export function pastedTable(
  plain: string,
  html: string,
  before = "",
): string | null {
  if (!/<table[\s>]/i.test(html)) return null;
  const rows = parseTsv(plain.replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
  const width = rows[0]?.length ?? 0;
  if (rows.length < 2 || width < 2) return null;
  if (rows.some((r) => r.length !== width)) return null;

  const first = rows[0] ?? [];
  const header =
    /<th[\s>]/i.test(html) ||
    first.every((c) => {
      const t = c.trim();
      return t !== "" && !NUMBER.test(t) && !DATE.test(t);
    });
  const head = header ? first : first.map(() => "");
  const body = header ? rows.slice(1) : rows;
  const lead =
    before === "" || before.endsWith("\n\n")
      ? ""
      : before.endsWith("\n")
        ? "\n"
        : "\n\n";
  return [
    `${lead}${markdownRow(head)}`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...body.map(markdownRow),
    "",
    "",
  ].join("\n");
}
