import { describe, expect, it, vi } from "vitest";

import { saveToSokosumiBookmarklet } from "./save-to-sokosumi-bookmarklet";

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

  it("keeps a long selection short enough for a link", () => {
    const { prompt } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "T",
      url: "https://u.test",
      selection: "a".repeat(5000),
    });

    expect(prompt).toBe(`T\nhttps://u.test\n\n> ${"a".repeat(1000)}`);
  });

  it("never splits an emoji at the cut", () => {
    const { prompt } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "T",
      url: "https://u.test",
      selection: `${"a".repeat(999)}😀😀`,
    });

    expect(prompt).toBe(`T\nhttps://u.test\n\n> ${"a".repeat(999)}😀`);
  });

  it("keeps a long selection in any script to a few kilobytes", () => {
    const { url } = runOnPage(saveToSokosumiBookmarklet("https://x.test"), {
      title: "T",
      url: "https://u.test",
      selection: "漢".repeat(5000),
    });

    expect(url.href.length).toBeLessThan(10_000);
  });

  it("has no characters a bookmark address would mangle", () => {
    const href = saveToSokosumiBookmarklet("https://app.sokosumi.com");
    expect(href).not.toMatch(/[%\n\r]/);
  });
});
