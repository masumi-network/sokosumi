import { splitFrontMatter } from "@/components/design-md/design-md-front-matter";

/** A top-level `key:` line; a front matter holds at least one. */
const YAML_KEY = /^[^\s:#\-[{][^:]*:(?:[ \t]|$)/;
/** A key, an indented line, a list item or a comment. A blank line is none of these. */
const YAML_LINE = /^(?:[^\s:#\-[{][^:]*:(?:[ \t]|$)|[ \t]+\S|- |#)/;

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
