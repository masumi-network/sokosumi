import { EditorState } from "@codemirror/state";

/**
 * The editor's document is the file's text, not a tree rebuilt from it, so
 * opening and saving cannot change a byte. The one thing CodeMirror does on
 * load is split lines at any of `\n`, `\r\n` or `\r` and join them with `\n`;
 * a file that uses `\r\n` throughout keeps it by telling the state to join
 * with `\r\n` again.
 *
 * ponytail: a file mixing line endings is saved with its majority ending.
 * Keep each line's own ending if that ever matters.
 */
export function lineSeparatorOf(text: string): "\r\n" | "\n" {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
  return crlf > lf ? "\r\n" : "\n";
}

export function createDocumentState(
  text: string,
  extensions: import("@codemirror/state").Extension[] = [],
) {
  return EditorState.create({
    doc: text,
    extensions: [
      EditorState.lineSeparator.of(lineSeparatorOf(text)),
      ...extensions,
    ],
  });
}

/** What the file would contain if saved straight after opening. */
export function roundTrip(text: string): string {
  return createDocumentState(text).sliceDoc();
}
