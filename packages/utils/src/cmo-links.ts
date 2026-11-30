// Markdown links are scanned in a single O(n) pass so no input (including
// repeated escaped brackets like `\[Z`) can trigger polynomial backtracking.

/** An address written out in the text, without the punctuation after it. */
const BARE_ADDRESS = /(?<![(\[])https?:\/\/[^\s)\]]*[^\s)\].,;:!?]/g;

/** Web's sections, by the first part of their path. */
const SOKOSUMI_ROUTE =
  /^\/(?:account|ads|agents|billing|calendar|chat|connections|contacts|drive|history|newsletter|notifications|projects|schedules|seo|social|studio|tasks)(?:[/?#]|$)/;

interface MarkdownLinkMatch {
  index: number;
  whole: string;
  open: string | undefined;
  label: string;
  url: string;
  close: string | undefined;
}

function isLineTerminator(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

function isUrlDelimiter(ch: string): boolean {
  return (
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    /\s/.test(ch)
  );
}

/**
 * Finds `[label](url)`, and the brackets Core's receipts wrap an "Open …"
 * link in, in strictly O(n) time without regex backtracking. Cuso sometimes
 * writes spaces around the address: `[label]( /drive/… )`.
 */
function* scanMarkdownLinks(text: string): Generator<MarkdownLinkMatch> {
  const n = text.length;
  let cursor = 0;
  let minOpenIndex = 0;

  while (cursor < n) {
    const bracketIdx = text.indexOf("[", cursor);
    if (bracketIdx === -1) return;

    // Scan label: (?:[^[\]\\\n]|\\.)+
    let p = bracketIdx + 1;
    let failedAt = -1;
    while (p < n) {
      const code = text.charCodeAt(p);
      if (code === 0x5d /* ] */) {
        break;
      }
      if (code === 0x5b /* [ */) {
        failedAt = p;
        break;
      }
      if (code === 0x0a /* \n */) {
        failedAt = p + 1;
        break;
      }
      if (code === 0x5c /* \ */) {
        if (p + 1 < n && !isLineTerminator(text.charCodeAt(p + 1))) {
          p += 2;
          continue;
        }
        failedAt = p + 1;
        break;
      }
      p += 1;
    }

    if (failedAt !== -1) {
      cursor = failedAt;
      continue;
    }
    if (p >= n) {
      return;
    }
    if (p === bracketIdx + 1) {
      cursor = p + 1;
      continue;
    }

    const closeBracket = p;
    if (
      closeBracket + 1 >= n ||
      text.charCodeAt(closeBracket + 1) !== 0x28 /* ( */
    ) {
      cursor = closeBracket + 1;
      continue;
    }

    // Scan `([ \t]*([^()[\]\s]+)[ \t]*)`
    let u = closeBracket + 2;
    while (
      u < n &&
      (text.charCodeAt(u) === 0x20 || text.charCodeAt(u) === 0x09)
    ) {
      u += 1;
    }
    const urlStart = u;
    while (u < n && !isUrlDelimiter(text[u] ?? "")) {
      u += 1;
    }
    const urlEnd = u;
    if (urlEnd === urlStart) {
      cursor = u;
      continue;
    }
    while (
      u < n &&
      (text.charCodeAt(u) === 0x20 || text.charCodeAt(u) === 0x09)
    ) {
      u += 1;
    }
    if (u >= n || text.charCodeAt(u) !== 0x29 /* ) */) {
      cursor = u;
      continue;
    }

    const hasOpenParen =
      bracketIdx > minOpenIndex && text.charCodeAt(bracketIdx - 1) === 0x28;
    const hasCloseParen = u + 1 < n && text.charCodeAt(u + 1) === 0x29;
    const matchStart = hasOpenParen ? bracketIdx - 1 : bracketIdx;
    const matchEnd = hasCloseParen ? u + 2 : u + 1;

    yield {
      index: matchStart,
      whole: text.slice(matchStart, matchEnd),
      open: hasOpenParen ? "(" : undefined,
      label: text.slice(bracketIdx + 1, closeBracket),
      url: text.slice(urlStart, urlEnd),
      close: hasCloseParen ? ")" : undefined,
    };

    cursor = matchEnd;
    minOpenIndex = matchEnd;
  }
}

function opensSokosumi(url: string, origin: string): boolean {
  try {
    // A relative link is a Sokosumi route: Core writes them for Web.
    const target = new URL(url, origin);
    if (target.origin === origin) return true;
    // Cuso sometimes puts a Sokosumi address in front of such a route.
    // Sokosumi's own site stays linkable: it can be the business he markets.
    return (
      /(^|\.)sokosumi\.com$/.test(target.hostname) &&
      SOKOSUMI_ROUTE.test(target.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Text for CMO.xyz, where nothing opens Sokosumi: Cuso works outside it. A
 * link into Sokosumi (a route such as `/studio?…`, or its web address)
 * becomes its label, and one that only says where to open something
 * (`([Open post](/social?…))`) goes. Other links stay.
 */
export function withoutSokosumiLinks(text: string, webOrigin: string): string {
  const origin = new URL(webOrigin).origin;
  const withoutLinks = rewriteMarkdownLinks(text, origin);
  return rewrite(withoutLinks, BARE_ADDRESS, ([url]) =>
    opensSokosumi(url, origin) ? null : url,
  );
}

/**
 * Rewrites markdown links in a single linear pass. Dropped parenthesized
 * Sokosumi links (`([Open post](/social?...))`) also clean orphan list
 * separators (`": , , ."` → `"."`, `": ([...]), Item B."` → `": Item B."`)
 * so already-stored and live CMO receipt lists never show dangling commas.
 */
function rewriteMarkdownLinks(text: string, origin: string): string {
  let out = "";
  let last = 0;
  let droppedPrev = false;
  let droppedAfterColon = false;
  for (const match of scanMarkdownLinks(text)) {
    const before = text.slice(last, match.index);
    const { whole, open, label, url, close } = match;
    const isSokosumi = opensSokosumi(url, origin);
    const drop = isSokosumi && Boolean(open && close);
    if (drop) {
      if (droppedPrev && /^[ \t]*,[ \t]*$/.test(before)) {
        // Consecutive dropped link in the same comma-separated list.
      } else {
        out = appendAfterDropped(
          out,
          before.replace(/[ \t]+$/, ""),
          droppedPrev,
          droppedAfterColon,
          false,
        );
        droppedAfterColon = out.endsWith(":");
      }
      droppedPrev = true;
    } else {
      const replacement = isSokosumi
        ? `${open ?? ""}${label}${close ?? ""}`
        : whole;
      out =
        appendAfterDropped(out, before, droppedPrev, droppedAfterColon, true) +
        replacement;
      droppedPrev = false;
      droppedAfterColon = false;
    }
    last = match.index + whole.length;
  }
  return appendAfterDropped(
    out,
    text.slice(last),
    droppedPrev,
    droppedAfterColon,
    false,
  );
}

function appendAfterDropped(
  out: string,
  tail: string,
  droppedPrev: boolean,
  droppedAfterColon: boolean,
  beforeKeptMatch: boolean,
): string {
  if (!droppedPrev) return out + tail;
  if ((droppedAfterColon && out.endsWith(":")) || out.endsWith(",")) {
    const commaMatch = /^[ \t]*,[ \t]*/.exec(tail);
    if (commaMatch) {
      const rest = tail.slice(commaMatch[0].length);
      return /^[.!?;\r\n]/.test(rest) || (!beforeKeptMatch && rest === "")
        ? out.slice(0, -1) + rest
        : `${out} ${rest}`;
    }
    if (
      /^[ \t]*[.!?;\r\n]/.test(tail) ||
      (!beforeKeptMatch && /^[ \t]*$/.test(tail))
    ) {
      return out.slice(0, -1) + tail.replace(/^[ \t]+/, "");
    }
  }
  return out + tail;
}

/** Replaces each match; `null` drops it together with the spaces before it. */
function rewrite(
  text: string,
  pattern: RegExp,
  replace: (match: RegExpExecArray) => string | null,
): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(last, match.index);
    const replacement = replace(match);
    out += replacement === null ? before.trimEnd() : before + replacement;
    last = match.index + match[0].length;
  }
  return out + text.slice(last);
}
