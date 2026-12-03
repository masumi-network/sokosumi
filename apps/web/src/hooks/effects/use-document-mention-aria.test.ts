import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDocumentMentionAria } from "./use-document-mention-aria";

function viewWith(content: HTMLElement) {
  return { current: { contentDOM: content } };
}

describe("useDocumentMentionAria", () => {
  it("points the editor at the active option while the menu is open", () => {
    const content = document.createElement("div");
    const view = viewWith(content);
    const { rerender } = renderHook(
      ({ activeId }) =>
        useDocumentMentionAria(view, { listId: "list", activeId }),
      { initialProps: { activeId: "list-option-0" as string | null } },
    );
    expect(content.getAttribute("aria-autocomplete")).toBe("list");
    expect(content.getAttribute("aria-controls")).toBe("list");
    expect(content.getAttribute("aria-activedescendant")).toBe("list-option-0");

    rerender({ activeId: "list-option-1" });
    expect(content.getAttribute("aria-activedescendant")).toBe("list-option-1");

    rerender({ activeId: null });
    expect(content.hasAttribute("aria-controls")).toBe(false);
    expect(content.hasAttribute("aria-activedescendant")).toBe(false);
  });
});
