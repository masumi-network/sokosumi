/**
 * Zero-dependency, XSS-safe exporters for CMO SEO articles and landing pages:
 * - Markdown with YAML frontmatter (for Hugo, Astro, Next.js, Ghost, etc.)
 * - Standalone semantic HTML5 document (for Webflow, WordPress, Framer, etc.)
 */

export interface SeoExportInput {
  title: string;
  keyword?: string | null;
  description?: string | null;
  markdown: string;
}

export function seoExportStem(title: string): string {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return stem || "seo-page";
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeYamlString(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replace(/\r?\n/g, " ")
    .trim();
}

/**
 * Extracts a leading `Description: ...` (and optional `Title: ...`) metadata
 * header line produced by Cuso's long-form writing skill, stripping those
 * header lines from the publishable body so they never render as body copy.
 */
export function extractDraftMetadata(markdown: string): {
  description: string | null;
  body: string;
} {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length && !(lines[index] ?? "").trim()) {
    index += 1;
  }
  // Leave existing YAML frontmatter untouched.
  if ((lines[index] ?? "").trim() === "---") {
    return { description: null, body: markdown.trim() };
  }

  let description: string | null = null;
  let consumedHeader = false;
  while (index < lines.length) {
    const trimmed = (lines[index] ?? "").trim();
    const descMatch =
      /^(?:\*\*)?(?:meta\s+)?description(?:\*\*)?\s*:\s*(.+)$/i.exec(trimmed);
    if (descMatch?.[1]) {
      description = descMatch[1].replace(/^\*\*|\*\*$/g, "").trim();
      consumedHeader = true;
      index += 1;
      continue;
    }
    if (consumedHeader && !trimmed) {
      index += 1;
      continue;
    }
    break;
  }

  if (!consumedHeader) {
    return { description: null, body: markdown.trim() };
  }
  return {
    description,
    body: lines.slice(index).join("\n").trim(),
  };
}

/** Adds clean YAML frontmatter unless the Markdown already begins with one. */
export function markdownWithFrontmatter(input: SeoExportInput): string {
  const trimmed = input.markdown.trim();
  if (/^---\r?\n/.test(trimmed)) return `${trimmed}\n`;
  const extracted = extractDraftMetadata(trimmed);
  const description =
    extracted.description ?? input.description?.trim() ?? null;
  const lines = ["---", `title: "${escapeYamlString(input.title)}"`];
  if (description) {
    lines.push(`description: "${escapeYamlString(description)}"`);
  }
  if (input.keyword?.trim()) {
    lines.push(`keyword: "${escapeYamlString(input.keyword)}"`);
  }
  lines.push("---", "");
  return `${lines.join("\n")}\n${extracted.body}\n`;
}

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return parsed.toString();
}

const INLINE_TOKEN =
  /(\[[^\]\n]+\]\([^)\s]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;

/** Renders inline Markdown tokens into HTML with every raw character escaped. */
function renderInlineHtml(text: string): string {
  let out = "";
  let cursor = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      out += escapeHtml(text.slice(cursor, start));
    }
    const token = match[0];
    if (token.startsWith("[")) {
      const sep = token.indexOf("](");
      const label = token.slice(1, sep);
      const url = token.slice(sep + 2, -1);
      const href = safeHref(url);
      out += href
        ? `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`
        : escapeHtml(label);
    } else if (token.startsWith("`")) {
      out += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith("**")) {
      out += `<strong>${escapeHtml(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith("*")) {
      out += `<em>${escapeHtml(token.slice(1, -1))}</em>`;
    }
    cursor = start + token.length;
  }
  if (cursor < text.length) {
    out += escapeHtml(text.slice(cursor));
  }
  return out;
}

function splitTableRow(line: string): string[] {
  const stripped = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return stripped.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/** Converts Markdown blocks into clean semantic HTML inside `<article>`. */
export function markdownToHtmlBody(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const raw = lines[index] ?? "";
    const trimmed = raw.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    // Skip YAML frontmatter if already present in the draft.
    if (index === 0 && trimmed === "---") {
      index += 1;
      while (index < lines.length && (lines[index] ?? "").trim() !== "---") {
        index += 1;
      }
      index += 1;
      continue;
    }

    // Fenced code block: ```lang ... ```
    if (trimmed.startsWith("```")) {
      index += 1;
      const codeLines: string[] = [];
      while (
        index < lines.length &&
        !(lines[index] ?? "").trim().startsWith("```")
      ) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      index += 1;
      blocks.push(
        `<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
      );
      continue;
    }

    // Markdown pipe table (header + separator + body rows).
    if (
      trimmed.includes("|") &&
      index + 1 < lines.length &&
      isTableSeparator(lines[index + 1] ?? "")
    ) {
      const headers = splitTableRow(trimmed);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length) {
        const rowLine = (lines[index] ?? "").trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      const thead = `  <thead>\n    <tr>${headers.map((cell) => `<th>${renderInlineHtml(cell)}</th>`).join("")}</tr>\n  </thead>`;
      const tbody =
        rows.length > 0
          ? `\n  <tbody>\n${rows.map((cells) => `    <tr>${cells.map((cell) => `<td>${renderInlineHtml(cell)}</td>`).join("")}</tr>`).join("\n")}\n  </tbody>`
          : "";
      blocks.push(`<table>\n${thead}${tbody}\n</table>`);
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length;
      blocks.push(
        `<h${level}>${renderInlineHtml(heading[2].trim())}</h${level}>`,
      );
      index += 1;
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length) {
        const line = (lines[index] ?? "").trim();
        const item = /^[-*+]\s+(.+)$/.exec(line);
        if (!item?.[1]) break;
        items.push(`  <li>${renderInlineHtml(item[1].trim())}</li>`);
        index += 1;
      }
      blocks.push(`<ul>\n${items.join("\n")}\n</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length) {
        const line = (lines[index] ?? "").trim();
        const item = /^\d+\.\s+(.+)$/.exec(line);
        if (!item?.[1]) break;
        items.push(`  <li>${renderInlineHtml(item[1].trim())}</li>`);
        index += 1;
      }
      blocks.push(`<ol>\n${items.join("\n")}\n</ol>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const line = (lines[index] ?? "").trim();
        if (!line.startsWith(">")) break;
        quoteLines.push(line.replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(
        `<blockquote><p>${renderInlineHtml(quoteLines.join(" ").trim())}</p></blockquote>`,
      );
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const line = (lines[index] ?? "").trim();
      if (
        !line ||
        line.startsWith("```") ||
        /^#{1,4}\s+/.test(line) ||
        /^[-*+]\s+/.test(line) ||
        /^\d+\.\s+/.test(line) ||
        line.startsWith(">") ||
        (line.includes("|") &&
          index + 1 < lines.length &&
          isTableSeparator(lines[index + 1] ?? ""))
      ) {
        break;
      }
      paragraph.push(line);
      index += 1;
    }
    blocks.push(`<p>${renderInlineHtml(paragraph.join(" "))}</p>`);
  }

  return blocks.join("\n");
}

/** Builds a standalone, ready-to-publish HTML5 document with escaped metadata. */
export function markdownToHtmlDocument(input: SeoExportInput): string {
  const title = escapeHtml(input.title.trim() || "Article");
  const extracted = extractDraftMetadata(input.markdown);
  const metaDescription =
    extracted.description ?? input.description?.trim() ?? null;
  const description = metaDescription
    ? `\n  <meta name="description" content="${escapeHtml(metaDescription)}">`
    : "";
  const body = markdownToHtmlBody(extracted.body);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>${description}
</head>
<body>
<article>
${body}
</article>
</body>
</html>
`;
}
