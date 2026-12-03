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
  let fenced = false;
  text.split("\n").forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    const match = fenced ? null : OPEN.exec(raw);
    if (match && !TASK_LINK.test(raw)) {
      todos.push({ line: i + 1, text: match[1] });
    }
  });
  return todos;
}

/** The line with its Task's link at the end. */
export function linkTodo(line: string, label: string, href: string): string {
  return `${line.trimEnd()} [${label}](${href})`;
}
