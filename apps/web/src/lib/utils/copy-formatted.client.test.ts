import { afterEach, expect, it, vi } from "vitest";
import { copyFormatted } from "./copy-formatted.client";

/** Stands in for the browser's ClipboardItem: keeps what each type resolves to. */
class FakeClipboardItem {
  constructor(readonly items: Record<string, Promise<Blob> | Blob>) {}
}

function stubClipboard(withItems: boolean) {
  const clipboard = {
    write: vi.fn().mockResolvedValue(undefined),
    writeText: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("navigator", { ...navigator, clipboard });
  vi.stubGlobal("ClipboardItem", withItems ? FakeClipboardItem : undefined);
  return clipboard;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("copies the Markdown as given, with rendered HTML beside it", async () => {
  const clipboard = stubClipboard(true);
  const markdown = "---\ntitle: Plan\n---\n\n# Plan\n";

  expect(await copyFormatted(markdown)).toBe(true);

  const [item] = clipboard.write.mock.calls[0][0] as FakeClipboardItem[];
  expect(await (await item.items["text/html"]).text()).toContain(
    "<h1>Plan</h1>",
  );
  expect(await (await item.items["text/plain"]).text()).toBe(markdown);
});

it("copies plain text and resolves false where the browser cannot copy formatting", async () => {
  const clipboard = stubClipboard(false);

  expect(await copyFormatted("# Plan")).toBe(false);
  expect(clipboard.writeText).toHaveBeenCalledWith("# Plan");
});
