import type { ReactNode } from "react";

const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/;
const BULLET = /^\s*[-*]\s+(.+)$/;
const NUMBERED = /^\s*(\d{1,2})[.)]\s+(.+)$/;
const INDENTED = /^\s{2,}\S/;

/** A list item's words, or null when the line is not one of this kind. */
function itemText(line: string, ordered: boolean): string | null {
  const found = (ordered ? NUMBERED : BULLET).exec(line);
  return (ordered ? found?.[2] : found?.[1])?.trim() ?? null;
}

/**
 * The list that starts at `at`: its items, an indented line joined to the
 * item above it, and blank lines inside it skipped while another item of the
 * same kind follows. `next` is the first line after it.
 */
function readList(
  lines: string[],
  at: number,
  ordered: boolean,
): { block: Block; next: number } {
  const start = ordered ? Number(NUMBERED.exec(lines[at] ?? "")?.[1]) : 1;
  const items: string[] = [];
  let index = at;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const item = itemText(line, ordered);
    if (item !== null) {
      items.push(item);
    } else if (INDENTED.test(line) && items.length > 0) {
      items[items.length - 1] = `${items.at(-1)} ${line.trim()}`;
    } else if (line.trim() === "") {
      let ahead = index + 1;
      while (ahead < lines.length && (lines[ahead] ?? "").trim() === "") {
        ahead++;
      }
      if (itemText(lines[ahead] ?? "", ordered) === null) break;
      index = ahead;
      continue;
    } else {
      break;
    }
    index++;
  }
  return { block: { kind: "list", ordered, start, items }, next: index };
}

/** A Markdown table row's cells, without the outer pipes. */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

type Block =
  | { kind: "text"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

/**
 * A message as text, lists and tables. A table is a header row, a rule row
 * ("|---|---|") and its rows; a list is lines that start with "- ", "* " or
 * "1. "; anything else stays text as written.
 */
export function messageBlocks(content: string): Block[] {
  const lines = content.split("\n");
  const blocks: Block[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join("\n").trim();
    if (joined) blocks.push({ kind: "text", text: joined });
    text = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const rule = lines[index + 1] ?? "";
    const ordered = NUMBERED.test(line);
    if (ordered || BULLET.test(line)) {
      flush();
      const { block, next } = readList(lines, index, ordered);
      blocks.push(block);
      index = next - 1;
      continue;
    }
    if (!ROW.test(line) || !RULE.test(rule)) {
      text.push(line);
      continue;
    }
    flush();
    const rows: string[][] = [];
    index += 2;
    while (index < lines.length && ROW.test(lines[index] ?? "")) {
      rows.push(cells(lines[index] ?? ""));
      index++;
    }
    index--;
    blocks.push({ kind: "table", head: cells(line), rows });
  }
  flush();
  return blocks;
}

/**
 * What Cuso wrote, as the owner reads it: his words, and a table where he
 * wrote one, instead of rows of pipes and dashes.
 */
export function MessageText({
  content,
  inline,
}: {
  content: string;
  /** Bold and links inside a line or a cell. */
  inline: (text: string) => ReactNode[];
}) {
  return messageBlocks(content).map((block, index) => {
    if (block.kind === "text") {
      return (
        <p key={index} className="txt">
          {inline(block.text)}
        </p>
      );
    }
    if (block.kind === "list") {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List
          key={index}
          className="txt txt-list"
          start={block.ordered && block.start !== 1 ? block.start : undefined}
        >
          {block.items.map((item, at) => (
            <li key={at}>{inline(item)}</li>
          ))}
        </List>
      );
    }
    return (
      <div key={index} className="seo-table-wrap chat-table">
        <table className="seo-table">
          <thead>
            <tr>
              {block.head.map((cell, column) => (
                <th key={column} scope="col">
                  {inline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, line) => (
              <tr key={line}>
                {block.head.map((_, column) => (
                  <td key={column}>{inline(row[column] ?? "")}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  });
}
