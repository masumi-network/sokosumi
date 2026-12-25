import DOMPurify from "dompurify";

import { isForward, isQuoteIntro, words } from "./quoted-text";

/** Text, tables, lists and links. No styles, forms, media, SVG, frames or `area`. */
const TAGS =
  "a abbr address article b bdi bdo big blockquote br caption center cite code col colgroup dd del dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q s samp section small span strike strong sub sup table tbody td tfoot th thead time tr tt u ul wbr".split(
    " ",
  );
/** `href`, `src` and `style` are the only ones that can name a resource; the hook below checks them. */
const ATTRIBUTES =
  "align alt bgcolor border cellpadding cellspacing color colspan dir face height href lang nowrap rowspan size span src start style title type valign width".split(
    " ",
  );
const CSS_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "calc"]);

/**
 * DOMPurify does not read CSS. A declaration stays only without an escape, a
 * comment or an at-rule, which could hide a `url(`, and only with functions
 * that load nothing.
 */
function safeStyle(style: string): string {
  return style
    .split(";")
    .filter(
      (declaration) =>
        !/[\\@]|\/\*/.test(declaration) &&
        // Starts only where a name starts: from every letter, a long word freezes the page.
        [...declaration.matchAll(/(?<![\w-])([\w-]*)\(/g)].every(([, name]) =>
          CSS_FUNCTIONS.has((name ?? "").toLowerCase()),
        ),
    )
    .join(";");
}

/** The absolute target, or null: a relative one would resolve against our own site. */
function safeLink(href: string): string | null {
  const url = URL.parse(href);
  return url && ["http:", "https:", "mailto:"].includes(url.protocol)
    ? url.href
    : null;
}

// Its own instance: hooks on the shared one would change every other caller.
const purify = DOMPurify(window);
purify.addHook("uponSanitizeAttribute", (_element, attribute) => {
  if (attribute.attrName === "style") {
    attribute.attrValue = safeStyle(attribute.attrValue);
  } else if (attribute.attrName === "href") {
    const link = safeLink(attribute.attrValue);
    if (link) attribute.attrValue = link;
    else attribute.keepAttr = false;
  } else if (
    attribute.attrName === "src" &&
    !/^data:image\/(png|jpe?g|gif|webp);/i.test(attribute.attrValue)
  ) {
    attribute.keepAttr = false;
  }
});
purify.addHook("afterSanitizeAttributes", (element) => {
  if (!element.hasAttribute("href")) return;
  element.setAttribute("target", "_blank");
  element.setAttribute("rel", "noopener noreferrer");
});

/** Only what is written here loads: nothing. It must stay the first element. */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

interface QuoteFold {
  subject: string;
  show: string;
  quoted: string;
  unchecked: string;
}

/** Whether anything a reader sees comes after the element. */
function isLast(element: Element): boolean {
  for (let node: Node = element; node.parentNode; node = node.parentNode) {
    for (let next = node.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === Node.COMMENT_NODE) continue;
      if (next.textContent?.trim()) return false;
      if (
        next instanceof Element &&
        (next.matches("img,table,hr") || next.querySelector("img,table,hr"))
      )
        return false;
    }
  }
  return true;
}

/** What introduces the quote right above it: one element, or one line of text. */
function introOf(quote: Element): ChildNode[] {
  const nodes: ChildNode[] = [];
  let text = "";
  for (let node = quote.previousSibling; node; node = node.previousSibling) {
    const isBlock = node instanceof Element && node.matches("div,p,br");
    // Past here stands another line, which may be the writer's own.
    if (isBlock && text.trim()) break;
    nodes.unshift(node);
    text = `${node.textContent ?? ""}${text}`;
    if (isQuoteIntro(text)) return nodes;
    if (isBlock && text.trim()) break;
  }
  return [];
}

/**
 * Folds the quote that ends an email, with `details`, which needs no script.
 * Always marked as unchecked: the HTML is not compared with the thread.
 */
function foldQuote(body: HTMLElement, fold: QuoteFold) {
  // A line per element: `textContent` would run a forward's marker into them.
  if (isForward(fold.subject, body.innerHTML.replace(/<[^>]*>/g, "\n"))) return;
  // The outermost of nested quotes comes first in the document.
  const quote = [...body.querySelectorAll("blockquote")].find(isLast);
  if (!quote) return;
  const rest = body.cloneNode(true) as HTMLElement;
  for (const copy of rest.querySelectorAll("blockquote")) copy.remove();
  const intro = introOf(quote);
  const introText = intro.map((node) => node.textContent ?? "").join("");
  // An email that is nothing but its quote stays open.
  if (words(rest.textContent ?? "") === words(introText)) return;
  const element = body.ownerDocument.createElement.bind(body.ownerDocument);
  const details = element("details");
  const summary = element("summary");
  summary.setAttribute("aria-label", fold.show);
  summary.title = fold.quoted;
  summary.textContent = "•••";
  const note = element("p");
  note.textContent = fold.unchecked;
  quote.replaceWith(details);
  const history = element("div");
  history.className = "quote";
  history.append(note, ...intro, quote);
  details.append(summary, history);
}

/**
 * A stranger's HTML as a document for a sandboxed `srcdoc` frame (spec T10).
 * The cleaned markup names nothing to load or run. If something slips through,
 * the policy blocks loads, also by `object` and `embed`, and the frame's sandbox
 * blocks scripts and `meta refresh`, which no policy stops.
 */
export function formattedMailDocument(html: string, fold: QuoteFold): string {
  const body = purify.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  }) as HTMLElement;
  foldQuote(body, fold);
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta http-equiv="x-dns-prefetch-control" content="off"><meta name="color-scheme" content="light"><style>body{margin:16px;font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%}summary{cursor:pointer;width:fit-content;list-style:none;color:#666;border:1px solid #ccc;border-radius:6px;padding:2px 12px}summary::-webkit-details-marker{display:none}.quote{margin-top:8px;border-left:2px solid #ccc;padding-left:12px;color:#666;font-size:smaller}.quote *{color:inherit!important;font-size:inherit!important}.quote blockquote{margin:0;border:0;padding:0}</style></head><body>${body.innerHTML}</body></html>`;
}
