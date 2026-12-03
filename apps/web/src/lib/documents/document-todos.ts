import { markdownLanguage } from "@codemirror/lang-markdown";

/** An open `- [ ]` line in a Document: 1-based line number and its text. */
export interface DocumentTodo {
  line: number;
  text: string;
}

const TASK_LINK = /\]\(\/tasks\//;

/**
 * Open checkbox lines that have no Task yet. The editor's own GFM parser
 * finds them, so code blocks (fenced or indented) never count and nested
 * tasks do. Only for the editor chunk: the parser is heavy.
 */
export function openTodos(text: string): DocumentTodo[] {
  const todos: DocumentTodo[] = [];
  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1))
    lineStarts.push(i + 1);
  markdownLanguage.parser.parse(text).iterate({
    enter(node) {
      if (node.name !== "TaskMarker") return;
      if (text.slice(node.from, node.to) !== "[ ]") return;
      let line = lineStarts.length - 1;
      while (lineStarts[line] > node.from) line -= 1;
      const end = text.indexOf("\n", node.to);
      const raw = text.slice(lineStarts[line], end === -1 ? undefined : end);
      const task = text.slice(node.to, end === -1 ? undefined : end).trim();
      if (task && !TASK_LINK.test(raw)) {
        todos.push({ line: line + 1, text: task });
      }
    },
  });
  return todos;
}

/** The line with its Task's link at the end. */
export function linkTodo(line: string, label: string, href: string): string {
  return `${line.trimEnd()} [${label}](${href})`;
}
