import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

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

/** Right-aligned in the table: every filled cell below the header is a number. */
function isNumberColumn(body: string[][], i: number): boolean {
  const filled = body.map((r) => (r[i] ?? "").trim()).filter(Boolean);
  return filled.length > 0 && filled.every((c) => NUMBER.test(c));
}

function markdownRow(cells: string[]): string {
  const text = cells.map((c) =>
    c
      .replace(/\s+/g, " ")
      .trim()
      .replaceAll("\\", "\\\\")
      .replaceAll("|", "\\|"),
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
  const table = html.slice(html.search(/<table[\s>]/i));
  const firstRow = table.slice(0, table.search(/<\/tr>/i) + 1 || undefined);
  const header =
    /<th[\s>]|<thead[\s>]/i.test(firstRow) ||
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
    `| ${head.map((_, i) => (isNumberColumn(body, i) ? "---:" : "---")).join(" | ")} |`,
    ...body.map(markdownRow),
    "",
    "",
  ].join("\n");
}

/**
 * Cells of one pipe-table row, still escaped, split where the editor's GFM
 * parser splits: at a pipe after an even run of backslashes.
 */
export function tableCells(row: string): string[] {
  const cells = [""];
  const s = row.trim().replace(/^\|/, "");
  let closed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i] ?? "";
    closed = c === "|";
    if (c === "\\") cells[cells.length - 1] += c + (s[++i] ?? "");
    else if (closed) cells.push("");
    else cells[cells.length - 1] += c;
  }
  if (closed) cells.pop();
  return cells.map((c) => c.trim());
}

/** A cell as readers see it: `\\` and `\|` unescaped. */
export function cellText(cell: string): string {
  return cell.replace(/\\([\\|])/g, "$1");
}

const CODE = new Set(["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock"]);

/** `pastedTable` at the editor's caret; null inside code, where a paste stays text. */
export function tablePasteAt(
  state: EditorState,
  plain: string,
  html: string,
): string | null {
  const from = state.selection.main.from;
  const tree = ensureSyntaxTree(state, from, 50) ?? syntaxTree(state);
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
    from,
    -1,
  );
  for (; node; node = node.parent) if (CODE.has(node.name)) return null;
  return pastedTable(plain, html, state.sliceDoc(Math.max(0, from - 2), from));
}
