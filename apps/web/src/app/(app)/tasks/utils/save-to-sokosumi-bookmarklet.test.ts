import { describe, expect, it, vi } from "vitest";

import {
  PROMPT_FRAGMENT_LIMIT,
  saveToSokosumiBookmarklet,
} from "./save-to-sokosumi-bookmarklet";

/** Runs the bookmarklet as a browser would on a page, and returns what it opened. */
function runOnPage(
  href: string,
  page: { title: string; url: string; selection?: string },
) {
  const open = vi.fn();
  const code = href.slice("javascript:".length);
  new Function("open", "getSelection", "document", "location", code)(
    open,
    () => page.selection ?? "",
    { title: page.title },
    { href: page.url },
  );
  expect(open).toHaveBeenCalledOnce();
  const [opened, target] = open.mock.calls[0];
  const url = new URL(opened);
  return {
    url,
    target,
    prompt: decodeURIComponent(url.hash.slice("#new-task=".length)),
  };
}

describe("saveToSokosumiBookmarklet", () => {
  it("opens New task on this Sokosumi with the page title and link", () => {
    const href = saveToSokosumiBookmarklet("https://app.sokosumi.com");
    expect(href.startsWith("javascript:")).toBe(true);

    const { url, target, prompt } = runOnPage(href, {
      title: "Pricing & plans | Acme",
      url: "https://acme.com/pricing?a=1&b=2#top",
    });

    expect(url.origin).toBe("https://app.sokosumi.com");
    expect(url.pathname).toBe("/tasks");
    // Nothing in the query: a fragment never reaches a server or its logs.
    expect(url.search).toBe("");
    expect(prompt).toBe(
      "Pricing & plans | Acme\nhttps://acme.com/pricing?a=1&b=2#top",
    );
    expect(target).toBe("_blank");
  });

  it("quotes the selected text under the link", () => {
    const { prompt } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "Post",
      url: "https://blog.test/p",
      selection: "  first line\nsecond line  ",
    });

    expect(prompt).toBe(
      "Post\nhttps://blog.test/p\n\n> first line\n> second line",
    );
  });

  it("never splits an emoji at the cut", () => {
    const { prompt } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "T",
      url: "https://u.test",
      selection: "😀".repeat(3000),
    });

    expect(prompt.startsWith("T\nhttps://u.test\n\n> 😀")).toBe(true);
    expect(prompt).toBe(prompt.toWellFormed());
  });

  it.each([
    [
      "emoji selection",
      { title: "T", url: "https://u.test", selection: "😀".repeat(5000) },
    ],
    [
      "CJK selection",
      { title: "T", url: "https://u.test", selection: "漢".repeat(5000) },
    ],
    ["long title", { title: "📈".repeat(5000), url: "https://u.test" }],
    ["long link", { title: "T", url: `https://u.test/?q=${"é".repeat(9000)}` }],
  ])("keeps the encoded prompt within budget with a %s", (_, page) => {
    const { url } = runOnPage(
      saveToSokosumiBookmarklet("https://x.test"),
      page,
    );

    expect(url.hash.length - "#new-task=".length).toBeLessThanOrEqual(
      PROMPT_FRAGMENT_LIMIT,
    );
  });

  it("keeps a short page whole", () => {
    const { prompt } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "T",
      url: "https://u.test",
      selection: "a".repeat(2000),
    });

    expect(prompt).toBe(`T\nhttps://u.test\n\n> ${"a".repeat(2000)}`);
  });

  it("has no characters a bookmark address would mangle", () => {
    const href = saveToSokosumiBookmarklet("https://app.sokosumi.com");
    expect(href).not.toMatch(/[%\n\r]/);
  });
});
