import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commands } from "vitest/browser";

import { formattedMailDocument as formatMail } from "./formatted-mail";

const LABELS = {
  subject: "Re: Offer",
  show: "Show earlier message",
  quoted: "Quoted text",
  unchecked: "Not checked",
};
const formattedMailDocument = (html: string, subject = LABELS.subject) =>
  formatMail(html, { ...LABELS, subject });

/** Every remote address in the fixtures; no test may ever request it. */
const TRACKER = "https://tracker.invalid";

/** What a stranger may send, by the threat it carries (spec T10). */
const HOSTILE_MAIL: Record<string, string> = {
  script: `<script src="${TRACKER}/s.js"></script><script>parent.document.title="owned"</script>`,
  "event handler": `<img src="${TRACKER}/x.gif" onerror="parent.document.title='owned'"><p onclick="alert(1)" onmouseover="alert(1)">hi</p>`,
  "script link": `<a href="javascript:alert(1)">a</a><a href=" java&#10;script:alert(1)">b</a><a href="vbscript:x">c</a>`,
  "data link": `<a href="data:text/html,<script>alert(1)</script>">a</a>`,
  "relative link": `<a href="/api/auth/sign-out">a</a><a href="https:/admin">b</a><a href="//tracker.invalid/x">c</a>`,
  "remote image": `<img src="${TRACKER}/open.gif" width="1" height="1"><img src="//tracker.invalid/open.gif"><img src="/tracker.invalid/open.gif">`,
  "lazy image": `<img loading="lazy" lowsrc="${TRACKER}/l.gif" dynsrc="${TRACKER}/d.gif" longdesc="${TRACKER}/t">`,
  srcset: `<img srcset="${TRACKER}/1x.gif 1x, ${TRACKER}/2x.gif 2x"><picture><source srcset="${TRACKER}/p.webp"><img src="${TRACKER}/p.gif"></picture>`,
  "style import": `<style>@import "${TRACKER}/a.css"; @font-face{font-family:x;src:url(${TRACKER}/f.woff)} body{background:url(${TRACKER}/b.gif);font-family:x}</style><p>text</p>`,
  "style url": `<p style="background:url(${TRACKER}/bg.gif)">a</p><p style="color:red;background-image:URL( '${TRACKER}/q.gif' )">b</p><li style="list-style:url(${TRACKER}/li.gif)">c</li>`,
  "style image-set": `<p style="background-image:image-set('${TRACKER}/s.png' 1x)">a</p><p style="background-image:-webkit-image-set(url(${TRACKER}/w.png) 1x)">b</p>`,
  "escaped style url": `<p style="background:u\\72l(${TRACKER}/esc.gif)">a</p><p style="background:\\75\\72\\6c(${TRACKER}/esc2.gif)">b</p>`,
  "other style functions": `<p style="background:cross-fade(url(${TRACKER}/c.gif),red);cursor:url(${TRACKER}/c.cur),auto;width:expression(alert(1))">a</p>`,
  "table background": `<table background="${TRACKER}/t.gif"><tr><td background="${TRACKER}/td.gif">a</td></tr></table>`,
  form: `<form action="${TRACKER}/f"><input name="password" type="image" src="${TRACKER}/i.gif"><button formaction="${TRACKER}/b">Sign in</button></form>`,
  base: `<base href="${TRACKER}/" target="_top"><a href="x">a</a><img src="x.gif">`,
  "meta refresh": `<meta http-equiv="refresh" content="0;url=${TRACKER}/r"><p>a</p>`,
  "link element": `<link rel="stylesheet" href="${TRACKER}/l.css"><link rel="preconnect" href="${TRACKER}"><link rel="prefetch" href="${TRACKER}/pf">`,
  svg: `<svg><image href="${TRACKER}/i.svg"/><use href="${TRACKER}/u.svg#a"/><script>alert(1)</script><a href="javascript:alert(1)"><text>x</text></a></svg>`,
  "svg data image": `<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='${TRACKER}/n.gif'/></svg>">`,
  media: `<video poster="${TRACKER}/p.jpg" src="${TRACKER}/v.mp4" autoplay></video><audio src="${TRACKER}/a.mp3" autoplay></audio>`,
  frames: `<iframe src="${TRACKER}/f"></iframe><iframe srcdoc="<img src='${TRACKER}/n.gif'>"></iframe><object data="${TRACKER}/o"></object><embed src="${TRACKER}/e">`,
  "wrapper escape": `</body></html><meta http-equiv="Content-Security-Policy" content="default-src *"><img src="${TRACKER}/after.gif">`,
  mutation: `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=${TRACKER}/m.gif onerror=alert(1)&gt;">`,
};

/** Ordinary formatting that must survive. */
const HARMLESS_MAIL = `<h1 style="color:rgb(10, 20, 30);font-weight:700">Offer</h1><table bgcolor="#eeeeee" width="100%"><tr><td align="center">Cell</td></tr></table><p>See <a href="https://link.invalid/offer?a=1&amp;b=2">the offer</a> or <a href="mailto:ann@customer.test">write</a>.</p><img alt="dot" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">`;

declare module "vitest/browser" {
  interface BrowserCommands {
    watchMailRequests(): Promise<void>;
    takeMailRequests(): Promise<string[]>;
    openMailLink(
      name: string,
    ): Promise<{ url: string; hasOpener: boolean; referrer: string }>;
  }
}

// In a browser only: happy-dom skips elements, so DOMPurify keeps scripts there.
/** The stranger's part of the document, parsed as the frame will parse it. */
function renderedBody(html: string): HTMLElement {
  return new DOMParser().parseFromString(
    formattedMailDocument(html),
    "text/html",
  ).body;
}

describe("formattedMailDocument", () => {
  it.each(Object.entries(HOSTILE_MAIL))(
    "leaves nothing that runs or loads: %s",
    (_threat, html) => {
      const body = renderedBody(html);
      expect(
        body.querySelector(
          "script,style,link,meta,base,form,input,button,svg,math,video,audio,source,picture,iframe,object,embed",
        ),
      ).toBeNull();
      for (const element of body.querySelectorAll("*")) {
        for (const { name, value } of element.attributes) {
          expect(name).not.toMatch(
            /^on|srcset|poster|background|action|ping|lowsrc|dynsrc|longdesc/,
          );
          if (name === "src") expect(value).toMatch(/^data:image\/gif;/);
          if (name === "href") expect(value).toMatch(/^(https?:\/\/|mailto:)/);
          if (name === "style")
            expect(value).not.toMatch(
              /url|image-set|cross-fade|expression|\\/i,
            );
          // Only a link the reader clicks may still name the stranger's host.
          if (name !== "href" && name !== "title")
            expect(value).not.toContain(TRACKER);
        }
      }
    },
  );

  it("keeps links from resolving against our own site", () => {
    const links = [
      ...renderedBody(HOSTILE_MAIL["relative link"] ?? "").querySelectorAll(
        "a",
      ),
    ].map((link) => link.getAttribute("href"));
    // "https:/admin" is a host of its own, never our /admin.
    expect(links).toEqual([null, "https://admin/", null]);
  });

  it("keeps ordinary formatting, and opens links in a new tab without an opener", () => {
    const body = renderedBody(HARMLESS_MAIL);
    expect(body.querySelector("h1")?.getAttribute("style")).toBe(
      "color:rgb(10, 20, 30);font-weight:700",
    );
    expect(body.querySelector("td")?.textContent).toBe("Cell");
    expect(body.querySelector("img")?.getAttribute("src")).toMatch(/^data:/);
    const [offer, mail] = body.querySelectorAll("a");
    expect(offer?.getAttribute("href")).toBe(
      "https://link.invalid/offer?a=1&b=2",
    );
    expect(mail?.getAttribute("href")).toBe("mailto:ann@customer.test");
    for (const link of [offer, mail]) {
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("reads a very long style in linear time", () => {
    const word = "a".repeat(200_000);
    const start = performance.now();
    const body = renderedBody(
      `<p style="color:red;${word};x:${word}(1)">a</p>`,
    );
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(body.querySelector("p")?.getAttribute("style")).toBe(
      `color:red;${word}`,
    );
  });

  it("puts the policy before anything a stranger wrote", () => {
    expect(formattedMailDocument("<p>hi</p>")).toMatch(
      /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">/,
    );
  });
});

describe("the quote that ends a formatted email", () => {
  const folded = (html: string, subject?: string) =>
    new DOMParser()
      .parseFromString(formattedMailDocument(html, subject), "text/html")
      .body.querySelector("details");

  it("folds behind a named button, and says it is not checked", () => {
    const details = folded(
      `<p>Yes.</p><div>Ann wrote:<br><blockquote>Can you?<blockquote>Older</blockquote></blockquote></div><br>`,
    );
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.ariaLabel).toBe(LABELS.show);
    expect(details?.textContent).toContain(LABELS.unchecked);
    expect(details?.textContent).toContain("Can you?Older");
    expect(details?.textContent).not.toContain("Yes.");
  });

  const INTRO =
    'On Mon, 21 Dec 2026 at 10:00, Ann &lt;<a href="mailto:ann@example.com">ann@example.com</a>&gt; wrote:';
  it.each([
    ["Gmail", `<div>Yes.</div><br><div><div>${INTRO}<br></div>`],
    ["a bare line", `<div>Yes.<br><br>${INTRO}<br>`],
  ])("folds the introduction of %s with the quote", (_case, above) => {
    const html = `${above}<blockquote>Can you?</blockquote></div>`;
    const details = folded(html);
    expect(details?.textContent).toMatch(/On Mon.*wrote:\s*Can you\?/);
    expect(details?.textContent).not.toContain("Yes.");
  });

  it("keeps the writer's own line above the quote visible", () => {
    const html =
      "<div>On 21 Dec 2026 we met.</div><div>Ann wrote:</div><blockquote>Can you?</blockquote>";
    expect(folded(html)?.textContent).not.toContain("we met");
  });

  it.each([
    [
      "an answer follows it",
      "<p>Hi</p><blockquote>Can you?</blockquote><p>Yes.</p>",
    ],
    ["it is the whole email", "<blockquote>Can you?</blockquote>"],
    [
      "it is the whole email, with its introduction",
      "<div>On 21 Dec 2026, Ann wrote:</div><blockquote>Can you?</blockquote>",
    ],
    [
      "it is forwarded",
      "<p>FYI</p><blockquote>Begin forwarded message:<br>Offer</blockquote>",
    ],
  ])("stays open when %s", (_case, html) => {
    expect(folded(html)).toBeNull();
  });

  it("stays open in an email whose subject says it is forwarded", () => {
    expect(
      folded("<p>FYI</p><blockquote>Offer</blockquote>", "Fwd: Offer"),
    ).toBeNull();
  });
});

/** The frame as `MailboxEmailBody` renders it. */
function show(document_: string) {
  const frame = document.createElement("iframe");
  frame.title = "mail";
  frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = document_;
  document.body.append(frame);
}

/** Gives an email its own address, since its requests may arrive during a later test. */
function unprotected(html: string): string {
  return html.replaceAll("tracker.invalid", "unprotected.invalid");
}

const requests: string[] = [];
async function seenRequests(): Promise<string[]> {
  requests.push(...(await commands.takeMailRequests()));
  return requests;
}

/**
 * What the frames shown so far requested. A last, unprotected frame proves
 * the watch works and marks when they had their turn; `load` cannot, since
 * Chromium never fires it once the policy blocks a nested frame.
 */
async function requestsOfFrames(): Promise<string[]> {
  const last = `${TRACKER}/last.gif`;
  show(`<img src="${last}">`);
  await expect.poll(seenRequests).toContain(last);
  return requests.filter(
    (url) =>
      url !== last &&
      !url.startsWith("blob:") &&
      !url.includes("unprotected.invalid"),
  );
}

beforeEach(async () => {
  await commands.watchMailRequests();
  requests.length = 0;
});

afterEach(() => {
  for (const frame of document.querySelectorAll("iframe")) frame.remove();
});

it("requests nothing for any hostile email", async () => {
  const title = document.title;
  for (const html of Object.values(HOSTILE_MAIL))
    show(formattedMailDocument(html));
  expect(await requestsOfFrames()).toEqual([]);
  expect(document.title).toBe(title);
});

it("does not count what an unprotected frame of another test requests", async () => {
  show(unprotected(HOSTILE_MAIL.frames ?? ""));
  expect(await requestsOfFrames()).toEqual([]);
});

it("sees the same emails load when nothing protects them", async () => {
  for (const html of Object.values(HOSTILE_MAIL)) show(unprotected(html));
  await expect
    .poll(seenRequests)
    .toEqual(
      expect.arrayContaining(
        ["open.gif", "bg.gif", "a.css", "p.jpg", "esc.gif", "o", "e"].map(
          (path) => unprotected(`${TRACKER}/${path}`),
        ),
      ),
    );
});

it("requests nothing even if the sanitizer let everything through", async () => {
  const policyOnly = formattedMailDocument("SLOT");
  for (const html of Object.values(HOSTILE_MAIL))
    show(policyOnly.replace("SLOT", () => html));
  // WebKit draws its own media controls from blob: URLs, which are left out.
  expect(await requestsOfFrames()).toEqual([]);
});

it("opens a link in a new tab that cannot reach us", async () => {
  const here = location.href;
  show(formattedMailDocument(HARMLESS_MAIL));
  expect(await commands.openMailLink("the offer")).toEqual({
    url: "https://link.invalid/offer?a=1&b=2",
    hasOpener: false,
    referrer: "",
  });
  expect(location.href).toBe(here);
});
