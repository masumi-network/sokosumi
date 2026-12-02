/** Rows of text to the TSV Sheets and Excel put on the clipboard. */
export function serializeTsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((text) =>
          /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text,
        )
        .join("\t"),
    )
    .join("\n");
}

/** Parses TSV with quoted cells, doubled quotes and newlines inside quotes. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false; // current cell began with a quote
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "" && !started) {
      quoted = started = true;
    } else if (ch === "\t") {
      row.push(cell);
      cell = "";
      started = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      started = false;
    } else cell += ch;
  }
  // A trailing newline ends the last row; it does not start another.
  if (cell !== "" || row.length || started) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
