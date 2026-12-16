"use client";

import { GripHorizontal, PanelRight, PictureInPicture2, X } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { useNonModalDialog } from "../../hooks/effects/use-non-modal-dialog";
import { useChatPlace } from "../../hooks/use-chat-place";
import { AGENT_NAME } from "../../lib/agent";
import { withViewTransition } from "../../lib/scoped-transition";
import { CusoFace } from "../cuso";
import { ChatBubbleFace } from "./chat-bubble-face";
import { ChatCount, unreadLabel } from "./chat-count";

/** The resize handles: four sides, then four corners on top of them. */
const EDGES = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const;

interface ChatDockProps {
  unread?: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A page of its own beside the sidebar (/chat), over the docked choice. */
  full: boolean;
  /** Docked beside the page as a column, rather than floating over it. */
  docked: boolean;
  onDockedChange: (docked: boolean) => void;
  /** Cuso is running a turn: the closed bubble shows a dot. */
  working: boolean;
  /** The thread and the composer. */
  children: ReactNode;
}

/**
 * The chat on every page: Cuso's bubble in the corner, which opens into a
 * panel over the page. The page stays live behind it. The panel floats, or
 * docks beside the page as a column (the owner's choice, kept for the next
 * open), or fills the page as its own (`full`, from the sidebar's chat row);
 * on a phone the panel always fills the screen. The panel stays
 * mounted while shut, so it can grow out of the bubble and shrink back in.
 * Cuso stays in the bubble while the panel is open, with a close badge on it.
 * Floating, the owner can move it by its header and resize it by any side or
 * corner (`useChatPlace`).
 */
export function ChatDock({
  unread = 0,
  open,
  onOpenChange,
  full,
  docked,
  onDockedChange,
  working,
  children,
}: ChatDockProps) {
  const titleId = useId();
  const panelId = useId();
  const bubble = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useNonModalDialog(dialog, open);
  const place = useChatPlace(dialog, !full && !docked);

  const close = () => {
    onOpenChange(false);
    // The bubble hides behind a docked or phone panel: focus it once shown.
    window.setTimeout(() => bubble.current?.focus(), 0);
  };
  // The panel's new place is drawn once and the move between the two is
  // animated, not laid out again on every frame.
  const dock = (next: boolean) =>
    withViewTransition(() => onDockedChange(next));

  return (
    <>
      <dialog
        // Non-modal: the page behind stays live while the owner talks.
        ref={dialog}
        id={panelId}
        className={
          full ? "chat-dock full" : docked ? "chat-dock docked" : "chat-dock"
        }
        aria-labelledby={titleId}
        {...place.panel}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          close();
        }}
      >
        <header className="chat-dock-head" {...place.head}>
          <CusoFace size={26} />
          <h2 id={titleId}>{AGENT_NAME}</h2>
          <button
            type="button"
            className="chat-dock-action chat-dock-move"
            aria-label="Move chat. Use the arrow keys to move it."
            {...place.moveGrip}
          >
            <GripHorizontal size={18} aria-hidden="true" />
          </button>
          {full ? null : (
            <button
              type="button"
              className="chat-dock-action chat-dock-size"
              aria-label={docked ? "Float over the page" : "Dock to the side"}
              title={docked ? "Float over the page" : "Dock to the side"}
              onClick={() => dock(!docked)}
            >
              {docked ? (
                <PictureInPicture2 size={18} aria-hidden="true" />
              ) : (
                <PanelRight size={18} aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            className="chat-dock-action"
            aria-label="Close chat"
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {children}
        {/* Pointer handles along every side and corner. The keyboard resizes
            with the button below, which shows only while focused. */}
        <div className="chat-dock-edges" aria-hidden="true" {...place.edges}>
          {EDGES.map((edge) => (
            <span key={edge} data-edge={edge} />
          ))}
        </div>
        <button
          type="button"
          className="chat-dock-resize"
          aria-label="Resize chat. Use the arrow keys to resize it."
          {...place.resizeGrip}
        />
        <p className="sr-only" aria-live="polite">
          {place.said}
        </p>
      </dialog>
      <button
        ref={bubble}
        type="button"
        className="chat-bubble"
        aria-label={
          open
            ? "Close chat"
            : `Chat with ${AGENT_NAME}${unread ? ", " + unreadLabel(unread) : ""}`
        }
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
      >
        {/* A new element on each open and close, so he pops in and winks. */}
        <span key={open ? "open" : "shut"} className="chat-bubble-icon">
          <span
            className="chat-bubble-face"
            data-working={working && !open ? "" : undefined}
          >
            <ChatBubbleFace />
          </span>
        </span>
        <span className="chat-bubble-hi" aria-hidden="true">
          {open ? "Close" : "Need a hand?"}
        </span>
        {open ? (
          <span className="chat-bubble-close" aria-hidden="true">
            <X size={12} strokeWidth={3} />
          </span>
        ) : unread ? (
          <ChatCount count={unread} />
        ) : working ? (
          <span className="chat-bubble-dot" aria-hidden="true" />
        ) : null}
      </button>
    </>
  );
}
