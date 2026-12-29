import { afterEach, expect, it, vi } from "vitest";
import { htmlToMarkdownText } from "./html-to-markdown";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("converts pasted HTML without loading or running any of it", async () => {
  const ran = vi.fn();
  vi.stubGlobal("pastedHandler", ran);

  const markdown = htmlToMarkdownText(
    `<html><head><title>Page</title><style>p{}</style></head><body><!--StartFragment--><p>Hello <strong>world</strong></p><img src="data:image/png;base64,AA" onerror="pastedHandler()"><script>pastedHandler()</script><!--EndFragment--></body></html>`,
  );

  // The same image in the live page settles after any the paste started.
  await new Promise((resolve) => {
    const probe = new Image();
    probe.onerror = resolve;
    probe.src = "data:image/png;base64,AA";
  });

  expect(markdown).toContain("Hello **world**");
  expect(markdown).not.toMatch(/Page|p\{\}|pastedHandler/);
  expect(ran).not.toHaveBeenCalled();
});
