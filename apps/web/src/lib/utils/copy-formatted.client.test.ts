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

it("leaves a Document's front matter out of the formatted copy", async () => {
  const clipboard = stubClipboard(true);
  const markdown = "---\ntitle: Plan\n---\n\n# Plan\n\nShip it.\n";

  expect(await copyFormatted(markdown)).toBe(true);

  const [item] = clipboard.write.mock.calls[0][0] as FakeClipboardItem[];
  const html = await (await item.items["text/html"]).text();
  expect(html).toContain("<h1>Plan</h1>");
  expect(html).not.toContain("title: Plan");
  expect(await (await item.items["text/plain"]).text()).toBe(
    "# Plan\n\nShip it.\n",
  );
});

it("copies plain text and resolves false where the browser cannot copy formatting", async () => {
  const clipboard = stubClipboard(false);

  expect(await copyFormatted("# Plan")).toBe(false);
  expect(clipboard.writeText).toHaveBeenCalledWith("# Plan");
});
