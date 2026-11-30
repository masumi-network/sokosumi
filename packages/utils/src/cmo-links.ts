// Each pattern can only fail at the next bracket, so a run of brackets or
// spaces is read once, not once per character (CodeQL: polynomial regex).

/**
 * `[label](url)`, and the brackets Core's receipts wrap an "Open …" link in.
 * Cuso sometimes writes spaces around the address: `[label]( /drive/… )`.
 */
const MARKDOWN_LINK =
  /(\()?\[((?:[^[\]\\\n]|\\.)+)\]\([ \t]*([^()[\]\s]+)[ \t]*\)(\))?/g;

/** An address written out in the text, without the punctuation after it. */
const BARE_ADDRESS = /(?<![(\[])https?:\/\/[^\s)\]]*[^\s)\].,;:!?]/g;

/** Web's sections, by the first part of their path. */
const SOKOSUMI_ROUTE =
  /^\/(?:account|ads|agents|billing|calendar|chat|connections|contacts|drive|history|newsletter|notifications|projects|schedules|seo|social|studio|tasks)(?:[/?#]|$)/;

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
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const before = text.slice(last, match.index);
    const [whole, open, label, url, close] = match;
    const isSokosumi = opensSokosumi(url ?? "", origin);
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
