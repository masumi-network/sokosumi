/** An open `- [ ]` line in a Document: 1-based line number and its text. */
export interface DocumentTodo {
  line: number;
  text: string;
}

const OPEN = /^\s*[-*+] \[ \]\s+(\S.*?)\s*$/;
const TASK_LINK = /\]\(\/tasks\//;

/** Open checkbox lines that have no Task yet, outside code blocks. */
export function openTodos(text: string): DocumentTodo[] {
  const todos: DocumentTodo[] = [];
  // The open fence ("```", "~~~~"…): only the same character, at least as
  // long and alone on its line, closes it (CommonMark).
  let fence = "";
  text.split("\n").forEach((raw, i) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (marker && !fence) {
      fence = marker[1];
      return;
    }
    if (
      marker &&
      marker[1][0] === fence[0] &&
      marker[1].length >= fence.length &&
      !marker[2].trim()
    ) {
      fence = "";
      return;
    }
    const match = fence ? null : OPEN.exec(raw);
    if (match && !TASK_LINK.test(raw)) {
      todos.push({ line: i + 1, text: match[1] });
    }
  });
  return todos;
}

/**
 * The line with its Task's link at the end, after a no-break space so the
 * link never wraps onto a line of its own.
 */
export function linkTodo(line: string, label: string, href: string): string {
  return `${line.trimEnd()}\u00a0[${label}](${href})`;
}
