import type { EmailTemplateBlock, NewsletterBlock } from "@sokosumi/utils";

/**
 * Matches Mustache-style `{{variable}}` and dotted paths like `{{user.name}}`.
 * Bounded character classes keep matching strictly linear on untrusted input.
 */
export const TEMPLATE_VARIABLE_PATTERN =
  /\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g;

const FORBIDDEN_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

/**
 * Resolves a dotted variable path from a plain record without walking
 * prototype chains or stringifying objects into `[object Object]`.
 */
export function resolveTemplateVariable(
  variables: Record<string, unknown>,
  path: string,
): string {
  const segments = path.split(".");
  let current: unknown = variables;
  for (const segment of segments) {
    if (
      !segment ||
      FORBIDDEN_PATH_SEGMENTS.has(segment) ||
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return "";
    }
    current = (current as Record<string, unknown>)[segment];
  }
  if (
    typeof current === "string" ||
    typeof current === "number" ||
    typeof current === "boolean"
  ) {
    return String(current).replaceAll("\0", "");
  }
  return "";
}

export interface InterpolateTemplateTextOptions {
  /** Escape `& < > " '` in substituted variable values for raw HTML contexts. */
  escapeHtml?: boolean;
  /** Collapse CR/LF newlines to single spaces (for subjects and header values). */
  singleLine?: boolean;
}

export function interpolateTemplateText(
  template: string,
  variables: Record<string, unknown>,
  options: InterpolateTemplateTextOptions = {},
): string {
  const substituted = template.replace(
    TEMPLATE_VARIABLE_PATTERN,
    (_match, key: string) => {
      const value = resolveTemplateVariable(variables, key);
      return options.escapeHtml ? escapeHtmlText(value) : value;
    },
  );
  if (options.singleLine) {
    return substituted
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return substituted;
}

export function isSafeTemplateUrl(
  value: string | undefined,
  options: { allowMailto?: boolean } = {},
): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[\s\0]/.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return trimmed;
    }
    if (
      options.allowMailto &&
      parsed.protocol === "mailto:" &&
      parsed.pathname.trim().length > 0
    ) {
      return trimmed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Interpolates `{{variable}}` placeholders across all newsletter/email template
 * blocks. React Email escapes rendered text nodes; URLs are validated strictly
 * (`https:` / `mailto:` for buttons, `https:` only for images and social links).
 */
export function interpolateNewsletterBlocks(
  blocks: ReadonlyArray<EmailTemplateBlock | NewsletterBlock>,
  variables: Record<string, unknown>,
): NewsletterBlock[] {
  const result: NewsletterBlock[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        result.push({
          ...block,
          text: interpolateTemplateText(block.text, variables),
        });
        break;
      case "text":
        result.push({
          ...block,
          text: interpolateTemplateText(block.text, variables),
        });
        break;
      case "footer":
        result.push({
          ...block,
          text: interpolateTemplateText(block.text, variables),
        });
        break;
      case "button": {
        const label =
          interpolateTemplateText(block.label, variables, {
            singleLine: true,
          }) || "Open";
        const rawUrl = interpolateTemplateText(block.url, variables, {
          singleLine: true,
        });
        const safe = isSafeTemplateUrl(rawUrl, { allowMailto: true });
        result.push({
          type: "button",
          label,
          url: safe ?? "",
        });
        break;
      }
      case "image": {
        const rawUrl = interpolateTemplateText(block.url, variables, {
          singleLine: true,
        });
        const rawHref = block.href
          ? interpolateTemplateText(block.href, variables, { singleLine: true })
          : undefined;
        result.push({
          ...block,
          alt: interpolateTemplateText(block.alt, variables),
          url: isSafeTemplateUrl(rawUrl, { allowMailto: false }) ?? "",
          href: isSafeTemplateUrl(rawHref, { allowMailto: false }),
        });
        break;
      }
      case "columns":
        result.push({
          type: "columns",
          columns: block.columns.map((column) => {
            const rawImageUrl = column.imageUrl
              ? interpolateTemplateText(column.imageUrl, variables, {
                  singleLine: true,
                })
              : undefined;
            return {
              text: interpolateTemplateText(column.text, variables),
              ...(column.alt !== undefined
                ? { alt: interpolateTemplateText(column.alt, variables) }
                : {}),
              ...(rawImageUrl !== undefined
                ? {
                    imageUrl: isSafeTemplateUrl(rawImageUrl, {
                      allowMailto: false,
                    }),
                  }
                : {}),
            };
          }),
        });
        break;
      case "social": {
        const links = block.links.flatMap((link) => {
          const rawUrl = interpolateTemplateText(link.url, variables, {
            singleLine: true,
          });
          const safe = isSafeTemplateUrl(rawUrl, { allowMailto: false });
          return safe ? [{ network: link.network, url: safe }] : [];
        });
        if (links.length > 0) {
          result.push({ type: "social", links });
        }
        break;
      }
      case "divider":
      case "spacer":
        result.push(block);
        break;
    }
  }
  return result;
}

export function extractTemplateVariables(input: {
  subjectTemplate?: string | null;
  previewTextTemplate?: string | null;
  content?: ReadonlyArray<EmailTemplateBlock | NewsletterBlock>;
}): string[] {
  const names = new Set<string>();
  const collect = (text: string | null | undefined) => {
    if (!text) return;
    for (const match of text.matchAll(TEMPLATE_VARIABLE_PATTERN)) {
      if (match[1]) names.add(match[1]);
    }
  };
  collect(input.subjectTemplate);
  collect(input.previewTextTemplate);
  for (const block of input.content ?? []) {
    switch (block.type) {
      case "heading":
      case "text":
      case "footer":
        collect(block.text);
        break;
      case "button":
        collect(block.label);
        collect(block.url);
        break;
      case "image":
        collect(block.url);
        collect(block.alt);
        collect(block.href);
        break;
      case "columns":
        for (const column of block.columns) {
          collect(column.text);
          collect(column.alt);
          collect(column.imageUrl);
        }
        break;
      case "social":
        for (const link of block.links) {
          collect(link.url);
        }
        break;
      case "divider":
      case "spacer":
        break;
    }
  }
  return [...names].sort();
}
