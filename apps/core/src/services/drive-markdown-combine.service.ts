/**
 * Each source under its file name as a level-two heading, in order, so the
 * Document's own title stays the top heading. A source's own headings move
 * two levels down (at most to level six) so the outline nests. Code stays
 * as written: fenced blocks are skipped, leading indentation is kept, and a
 * fence a source leaves open is closed at its end so it cannot swallow the
 * next source.
 */
export function combinedMarkdown(
  sources: { name: string; text: string }[],
): string {
  return sources
    .map(({ name, text }) => {
      let fence: string | null = null;
      const lines = text
        .replace(/^(?:[ \t]*\r?\n)+/, "")
        .trimEnd()
        .split(/\r?\n/)
        .map((line) => {
          const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
          if (fence) {
            if (
              marker &&
              marker[1][0] === fence[0] &&
              marker[1].length >= fence.length &&
              !marker[2].trim()
            )
              fence = null;
            return line;
          }
          // A backtick fence's info string has no backticks; with one, the
          // line is inline code in a paragraph, not a fence.
          if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
            fence = marker[1];
            return line;
          }
          const heading = /^( {0,3})(#{1,6})(\s.*|)$/.exec(line);
          return heading
            ? `${heading[1]}${"#".repeat(Math.min(heading[2].length + 2, 6))}${heading[3]}`
            : line;
        });
      if (fence) lines.push(fence);
      const body = lines.join("\n");
      const title = name.replace(/\.(md|markdown|txt)$/i, "");
      return body ? `## ${title}\n\n${body}\n` : `## ${title}\n`;
    })
    .join("\n");
}
