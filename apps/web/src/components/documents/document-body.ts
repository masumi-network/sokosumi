import { splitFrontMatter } from "@/components/design-md/design-md-front-matter";

/**
 * A top-level `key:` line; a front matter holds at least one. The key starts
 * with a letter or `_`, so a quote, list or link line (`> Note: x`) is never one.
 */
const KEY = "[A-Za-z_][\\w .-]*:(?:[ \\t]|$)";
const YAML_KEY = new RegExp(`^${KEY}`);
/** A key, an indented line, a list item or a comment. A blank line is none of these. */
const YAML_LINE = new RegExp(`^(?:${KEY}|[ \\t]+\\S|- |#)`);

/**
 * A Document's Markdown without its YAML front matter, the file metadata a
 * reader never sees. Only a block of YAML lines with at least one `key:` and no
 * blank line counts, so two `---` rules around ordinary text stay content.
 */
export function documentBody(markdown: string): string {
  const split = splitFrontMatter(markdown);
  if (!split) return markdown;
  const lines = split.frontMatter.split(/\r?\n/);
  if (
    !lines.some((l) => YAML_KEY.test(l)) ||
    !lines.every((l) => YAML_LINE.test(l))
  )
    return markdown;
  return split.body.replace(/^(?:\r?\n)+/, "");
}
