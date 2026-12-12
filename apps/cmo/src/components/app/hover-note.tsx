"use client";

import { type ReactNode, useId, useRef } from "react";

/**
 * A short note that opens beside its trigger while the pointer or keyboard
 * focus is on it, in the top layer so a clipping parent never cuts it. The
 * trigger keeps its own press (a link still navigates), so touch reads the
 * same words on the page the trigger opens. Spread `triggerProps` on the
 * trigger and render `note(...)` beside it.
 */
export function useHoverNote() {
  const id = useId();
  const anchor = `--note-${id.replace(/\W/g, "")}`;
  const pop = useRef<HTMLDivElement>(null);
  const show = (open: boolean) => {
    const element = pop.current;
    if (typeof element?.showPopover !== "function") return;
    if (element.matches(":popover-open") === open) return;
    if (open) element.showPopover();
    else element.hidePopover();
  };
  return {
    triggerProps: {
      style: { anchorName: anchor },
      "aria-describedby": id,
      onMouseEnter: () => show(true),
      onMouseLeave: () => show(false),
      onFocus: () => show(true),
      onBlur: () => show(false),
      onKeyDown: (event: { key: string }) => {
        if (event.key === "Escape") show(false);
      },
    },
    note: (content: ReactNode) => (
      <div
        id={id}
        ref={pop}
        popover="manual"
        role="tooltip"
        className="source-pop hover-note"
        style={{ positionAnchor: anchor }}
      >
        {content}
      </div>
    ),
  };
}
