// @vitest-environment happy-dom

import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoOverview } from "../test-fixtures/cmo";
import { EntrySheet } from "./entry-sheet";

// The sheet's entrance has nothing to animate in a test DOM.
vi.mock("motion/react", () => {
  const plain =
    (Tag: "div" | "aside") =>
    ({
      initial: _initial,
      animate: _animate,
      exit: _exit,
      transition: _transition,
      ...rest
    }: Record<string, unknown>) => <Tag {...rest} />;
  return {
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    motion: { div: plain("div"), aside: plain("aside") },
  };
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const baseEntry = {
  id: "cal-1",
  date: "2026-10-27",
  time: "12:00",
  channel: "youtube",
  format: "short",
  title: "Trace a request through a workflow",
  status: "draft" as const,
  draft: "Original copy.",
};

function setNativeTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("EntrySheet PostPreview", () => {
  it("names each tracked placement and keeps a selectable bio URL for manual copying", async () => {
    const url = "https://example.org/?utm_content=post_cal-1_bio_1";
    const trackedLinks = ["body", "body", "bio"].map((placement, i) => ({
      placement,
      utmContent: `tag_${i}`,
      url: placement === "bio" ? url : `https://example.org/${i}`,
    }));
    await act(async () => {
      root.render(
        <EntrySheet
          entry={{ ...baseEntry, channel: "instagram", trackedLinks }}
          overview={cmoOverview()}
          onClose={() => {}}
        />,
      );
    });
    const names = Array.from(host.querySelectorAll("button"))
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter((name) => name?.startsWith("Copy tracked link"));
    expect(names).toEqual([
      "Copy tracked link 1 for Post",
      "Copy tracked link 2 for Post",
      "Copy tracked link 3 for Profile link",
    ]);
    expect(host.querySelector(".post-text.note")?.textContent).toBe(url);
  });

  it("keeps the video element mounted when saving edited post copy", async () => {
    const overview = cmoOverview();
    function Harness() {
      const [draft, setDraft] = useState(baseEntry.draft);
      return (
        <EntrySheet
          entry={{ ...baseEntry, draft }}
          media={{
            entryId: "cal-1",
            kind: "video",
            url: "https://blob/v.mp4",
          }}
          overview={overview}
          onClose={() => {}}
          onEdit={async (next) => {
            setDraft(next);
            return null;
          }}
        />
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });

    const videoBefore = host.querySelector("video");
    expect(videoBefore).not.toBeNull();

    const editButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit text",
    );
    expect(editButton).toBeDefined();
    await act(async () => {
      editButton?.click();
    });

    const textarea = host.querySelector("textarea");
    expect(textarea).not.toBeNull();
    await act(async () => {
      if (textarea) setNativeTextareaValue(textarea, "Updated copy.");
    });

    const saveButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    );
    expect(saveButton).toBeDefined();
    await act(async () => {
      saveButton?.click();
    });

    const videoAfter = host.querySelector("video");
    expect(videoAfter).toBe(videoBefore);
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toContain("Updated copy.");
    // The save is acknowledged where the owner pressed it.
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved.");

    // Reopening the editor shows the saved words, not the previous ones.
    const editAgainButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit text",
    );
    await act(async () => {
      editAgainButton?.click();
    });
    expect(host.querySelector("textarea")?.value).toBe("Updated copy.");
  });

  it("handles Escape and arrow keys, skipping arrows while typing in the edit textarea", async () => {
    const overview = cmoOverview();
    const onClose = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();

    await act(async () => {
      root.render(
        <EntrySheet
          entry={baseEntry}
          overview={overview}
          onClose={onClose}
          onPrev={onPrev}
          onNext={onNext}
          onEdit={async () => null}
        />,
      );
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    // Open the edit textarea: arrows stay with the editor, Escape still closes.
    const editButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit text",
    );
    await act(async () => {
      editButton?.click();
    });
    const textarea = host.querySelector("textarea");
    expect(textarea).not.toBeNull();

    await act(async () => {
      textarea?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
      textarea?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    await act(async () => {
      textarea?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("triggers one-click Regenerate visual on an unsent social post with media", async () => {
    const overview = cmoOverview();
    const onRegenerateVisual = vi.fn(async () => null);

    await act(async () => {
      root.render(
        <EntrySheet
          entry={baseEntry}
          media={{
            entryId: "cal-1",
            kind: "video",
            url: "https://blob/v.mp4",
          }}
          overview={overview}
          onClose={() => {}}
          onRegenerateVisual={onRegenerateVisual}
        />,
      );
    });

    const regenButton = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Regenerate visual"),
    );
    expect(regenButton).toBeDefined();
    await act(async () => {
      regenButton?.click();
    });
    expect(onRegenerateVisual).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Making a fresh visual.",
    );
  });

  it("sends optional remake direction when the owner uses With note", async () => {
    const overview = cmoOverview();
    const onRegenerateVisual = vi.fn(async () => null);

    await act(async () => {
      root.render(
        <EntrySheet
          entry={baseEntry}
          media={{
            entryId: "cal-1",
            kind: "image",
            url: "https://blob/i.png",
          }}
          overview={overview}
          onClose={() => {}}
          onRegenerateVisual={onRegenerateVisual}
        />,
      );
    });

    const noteToggle = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "With note",
    );
    expect(noteToggle).toBeDefined();
    await act(async () => {
      noteToggle?.click();
    });

    const input = host.querySelector<HTMLInputElement>("#regen-note-cal-1");
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, "Darker background, less text");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = input?.closest("form");
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });

    expect(onRegenerateVisual).toHaveBeenCalledWith(
      "Darker background, less text",
    );
  });
});

describe("EntrySheet non-social file editing", () => {
  it("edits a filed Markdown article inline and updates the displayed text immediately", async () => {
    const overview = cmoOverview();
    const onEdit = vi.fn(async () => null);
    const articleEntry = {
      id: "art-1",
      date: "2026-10-28",
      channel: "seo",
      format: "article",
      title: "Why founders automate marketing",
      status: "draft" as const,
      fileId: "file-art-1",
    };

    await act(async () => {
      root.render(
        <EntrySheet
          entry={articleEntry}
          overview={overview}
          onClose={() => {}}
          loadText={async () => "# Initial heading\n\nOriginal paragraph."}
          onEdit={onEdit}
        />,
      );
    });

    expect(host.textContent).toContain("Original paragraph.");
    const editButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Edit text",
    );
    expect(editButton).toBeDefined();
    await act(async () => {
      editButton?.click();
    });

    const textarea = host.querySelector("textarea");
    expect(textarea?.value).toBe("# Initial heading\n\nOriginal paragraph.");
    await act(async () => {
      if (textarea) {
        setNativeTextareaValue(
          textarea,
          "# Updated heading\n\nRevised paragraph.",
        );
      }
    });

    const saveButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    );
    await act(async () => {
      saveButton?.click();
    });

    expect(onEdit).toHaveBeenCalledWith(
      "# Updated heading\n\nRevised paragraph.",
    );
    expect(host.textContent).toContain("Revised paragraph.");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved.");
  });

  it("clears the previous entry's filed text immediately when stepping to another entry and drops stale resolutions", async () => {
    const overview = cmoOverview();
    const first = Promise.withResolvers<string | null>();
    const second = Promise.withResolvers<string | null>();
    const loadText = vi.fn((id: string) =>
      id === "art-1" ? first.promise : second.promise,
    );
    const makeArticle = (id: string, title: string) => ({
      id,
      date: "2026-10-28",
      channel: "seo",
      format: "article",
      title,
      status: "draft" as const,
      fileId: `file-${id}`,
    });

    await act(async () => {
      root.render(
        <EntrySheet
          entry={makeArticle("art-1", "First article")}
          overview={overview}
          onClose={() => {}}
          loadText={loadText}
        />,
      );
    });
    await act(async () => {
      first.resolve("Body of first article.");
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Body of first article.");

    await act(async () => {
      root.render(
        <EntrySheet
          entry={makeArticle("art-2", "Second article")}
          overview={overview}
          onClose={() => {}}
          loadText={loadText}
        />,
      );
    });
    expect(host.textContent).not.toContain("Body of first article.");

    await act(async () => {
      second.resolve("Body of second article.");
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Body of second article.");
  });
});
