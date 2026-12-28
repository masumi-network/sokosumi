import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { useSeoWorklistFocus } from "./use-seo-worklist-focus";

function WorklistHarness({
  focusStrategy,
  onFocusHandled,
  showStrategyRow = true,
  showSummaryRow = false,
  returned,
  highlighted,
  showReturnedRow = false,
  returnedActionKey = "returned",
}: {
  focusStrategy: false | "strategy" | "list";
  onFocusHandled: () => void;
  showStrategyRow?: boolean;
  showSummaryRow?: boolean;
  returned?: { key: string | null; handled: () => void };
  highlighted?: { key: string | null; handled: () => void };
  showReturnedRow?: boolean;
  returnedActionKey?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useSeoWorklistFocus(
    root,
    list,
    focusStrategy,
    onFocusHandled,
    returned,
    highlighted,
  );
  return (
    <div>
      <button type="button">Outside</button>
      <div ref={root}>
        <ul ref={list}>
          {showSummaryRow ? (
            <li>
              <details>
                <summary>Evidence item</summary>
              </details>
            </li>
          ) : (
            <li>
              <button type="button">First action</button>
            </li>
          )}
          {showStrategyRow ? (
            <li data-strategy-row>
              <button type="button">Strategy action</button>
            </li>
          ) : null}
          {showReturnedRow ? (
            <li>
              <button type="button" data-action-key={returnedActionKey}>
                Restored action
              </button>
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}

describe("useSeoWorklistFocus", () => {
  it("focuses the strategy row and invokes onFocusHandled with no arguments", () => {
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    const onFocusHandled = vi.fn();

    try {
      const { rerender } = render(
        <WorklistHarness
          focusStrategy={false}
          onFocusHandled={onFocusHandled}
        />,
      );
      expect(onFocusHandled).not.toHaveBeenCalled();

      rerender(
        <WorklistHarness
          focusStrategy="strategy"
          onFocusHandled={onFocusHandled}
        />,
      );
      const strategyButton = screen.getByRole("button", {
        name: "Strategy action",
      });
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
        block: "nearest",
      });
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
      expect(strategyButton).toHaveFocus();
      expect(onFocusHandled).toHaveBeenCalledExactlyOnceWith();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("a jump to the list lands on its first row, not on the strategy row", () => {
    const onFocusHandled = vi.fn();

    render(
      <WorklistHarness focusStrategy="list" onFocusHandled={onFocusHandled} />,
    );

    expect(screen.getByRole("button", { name: "First action" })).toHaveFocus();
    expect(onFocusHandled).toHaveBeenCalledExactlyOnceWith();
  });

  it("still invokes onFocusHandled when focusStrategy is true without a strategy row", () => {
    const onFocusHandled = vi.fn();

    render(
      <WorklistHarness
        focusStrategy="strategy"
        onFocusHandled={onFocusHandled}
        showStrategyRow={false}
      />,
    );

    expect(onFocusHandled).toHaveBeenCalledExactlyOnceWith();
  });

  it("recovers lost focus to the first row without calling onFocusHandled", () => {
    const onFocusHandled = vi.fn();
    const { rerender } = render(
      <WorklistHarness focusStrategy={false} onFocusHandled={onFocusHandled} />,
    );

    screen.getByRole("button", { name: "Strategy action" }).focus();
    rerender(
      <WorklistHarness
        focusStrategy={false}
        onFocusHandled={onFocusHandled}
        showStrategyRow={false}
        showSummaryRow={true}
      />,
    );
    expect(screen.getByText("Evidence item")).toHaveFocus();
    expect(onFocusHandled).not.toHaveBeenCalled();
  });

  it("gives the focus to a row that comes back, once the list shows it", () => {
    const onFocusHandled = vi.fn();
    const handled = vi.fn();
    const returned = { key: "returned", handled };
    const { rerender } = render(
      <WorklistHarness
        focusStrategy={false}
        onFocusHandled={onFocusHandled}
        returned={returned}
      />,
    );
    // The read has not shown the row yet: nothing moves, and the request stays.
    expect(document.body).toHaveFocus();
    expect(handled).not.toHaveBeenCalled();
    rerender(
      <WorklistHarness
        focusStrategy={false}
        onFocusHandled={onFocusHandled}
        returned={returned}
        showReturnedRow
      />,
    );
    expect(
      screen.getByRole("button", { name: "Restored action" }),
    ).toHaveFocus();
    expect(handled).toHaveBeenCalledOnce();
  });

  it("leaves focus alone when focus was outside the worklist", () => {
    const onFocusHandled = vi.fn();
    const { rerender } = render(
      <WorklistHarness focusStrategy={false} onFocusHandled={onFocusHandled} />,
    );

    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    rerender(
      <WorklistHarness
        focusStrategy={false}
        onFocusHandled={onFocusHandled}
        showStrategyRow={false}
      />,
    );
    expect(outside).toHaveFocus();
    expect(onFocusHandled).not.toHaveBeenCalled();
  });

  it("escapes special characters in action keys when focusing returned or highlighted rows", () => {
    const specialKey = "action:https://example.com/path[0]?a=1";
    const onFocusHandled = vi.fn();
    const handled = vi.fn();
    render(
      <WorklistHarness
        focusStrategy={false}
        onFocusHandled={onFocusHandled}
        highlighted={{ key: specialKey, handled }}
        showReturnedRow
        returnedActionKey={specialKey}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Restored action" }),
    ).toHaveFocus();
    expect(handled).toHaveBeenCalledOnce();
  });
});
