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
  // Open while the pointer or the focus is on the trigger: leaving one keeps
  // it open for the other. Escape or a press closes it.
  const on = useRef({ hover: false, focus: false });
  const sync = () => {
    const element = pop.current;
    if (typeof element?.showPopover !== "function") return;
    const open = on.current.hover || on.current.focus;
    if (element.matches(":popover-open") === open) return;
    if (open) element.showPopover();
    else element.hidePopover();
  };
  const hide = () => {
    on.current = { hover: false, focus: false };
    sync();
  };
  const set = (key: "hover" | "focus", value: boolean) => {
    on.current[key] = value;
    sync();
  };
  return {
    triggerProps: {
      style: { anchorName: anchor },
      "aria-describedby": id,
      onMouseEnter: () => set("hover", true),
      onMouseLeave: () => set("hover", false),
      onFocus: () => set("focus", true),
      onBlur: () => set("focus", false),
      onKeyDown: (event: { key: string }) => {
        if (event.key === "Escape") hide();
      },
      // A press opens a page where the trigger may unmount with focus on
      // it, and no blur follows: close the note first.
      onClickCapture: (event: {
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
      }) => {
        // A new tab or window leaves this page as it is.
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey) hide();
      },
    },
    note: (content: ReactNode) => (
      <div
        id={id}
        ref={pop}
        popover="manual"
        role="tooltip"
        className="hover-note"
        style={{ positionAnchor: anchor }}
      >
        {content}
      </div>
    ),
  };
}
