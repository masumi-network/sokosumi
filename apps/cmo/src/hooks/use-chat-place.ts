"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useRef,
  useState,
} from "react";
import {
  type ChatEdges,
  type ChatPlace,
  chatEdges,
  clampChatPlace,
  parseChatPlace,
  resizeChatPlace,
  sameChatPlace,
} from "../lib/chat-place";
import { useEventListener } from "./effects/use-event-listener";
import { useStoredString } from "./use-stored-string";

/** The panel floats, and so moves, only beside the sidebar: a phone fills. */
const FLOATING = "(min-width: 861px)";
/** One arrow key press; Shift moves four times as far. */
const STEP = 16;
/** A press that travels less than this is a click, not a drag. */
const SLOP = 4;

type Gesture = "move" | "resize";

interface Drag {
  /** Null moves the panel; otherwise the sides being dragged. */
  edges: ChatEdges | null;
  /** The element holding the pointer. */
  handle: Element;
  pointerX: number;
  pointerY: number;
  from: ChatPlace;
  last: ChatPlace | null;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

function paint(panel: HTMLElement, place: ChatPlace) {
  panel.style.setProperty("--chat-x", `${place.x}px`);
  panel.style.setProperty("--chat-y", `${place.y}px`);
  panel.style.setProperty("--chat-width", `${place.width}px`);
  panel.style.setProperty("--chat-height", `${place.height}px`);
  panel.setAttribute("data-placed", "");
}

function spoken(gesture: Gesture, [x, y]: [number, number]): string {
  if (gesture === "move") {
    const way = x < 0 ? "left" : x > 0 ? "right" : y < 0 ? "up" : "down";
    return `Chat moved ${way}`;
  }
  const way =
    x < 0 ? "narrower" : x > 0 ? "wider" : y < 0 ? "shorter" : "taller";
  return `Chat ${way}`;
}

/**
 * The floating chat panel's place and size, which the owner drags by the
 * header and resizes by any side or corner, or moves and resizes with the
 * arrow keys on two grips that show only while focused. Kept in this browser; a double-click on the header puts
 * it back in the corner. While a pointer drags, the panel is painted directly
 * and stored once on release, so the thread is not rendered on every frame.
 */
export function useChatPlace(
  panel: RefObject<HTMLElement | null>,
  floating: boolean,
) {
  const [stored, store] = useStoredString("cmo-chat-place");
  const saved = parseChatPlace(stored);
  // The server renders no place, so the window is there whenever one is.
  const place = saved ? clampChatPlace(saved, viewport()) : null;
  const [said, setSaid] = useState("");
  const drag = useRef<Drag | null>(null);
  const quiet = useRef<number | undefined>(undefined);

  const commit = (next: ChatPlace | null) =>
    store(next ? JSON.stringify(next) : null);
  const say = (text: string) => {
    setSaid(text);
    window.clearTimeout(quiet.current);
    // Announced by then, and no longer true once the panel moves again.
    quiet.current = window.setTimeout(() => setSaid(""), 1000);
  };
  const active = () => floating && window.matchMedia(FLOATING).matches;
  const measured = (): ChatPlace | null => {
    const node = panel.current;
    if (!node) return null;
    const box = node.getBoundingClientRect();
    return {
      x: box.left,
      y: box.top,
      width: node.offsetWidth,
      height: node.offsetHeight,
    };
  };

  // A smaller window brings a placed panel back inside it.
  useEventListener("window", "resize", () => {
    if (!saved) return;
    const fitted = clampChatPlace(saved, viewport());
    if (!sameChatPlace(fitted, saved)) commit(fitted);
  });

  const start = (
    event: PointerEvent<HTMLElement>,
    edges: ChatEdges | null,
  ): void => {
    if (!active() || event.button !== 0) return;
    const from = measured();
    if (!from) return;
    const handle = event.target as Element;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag.current = {
      edges,
      handle,
      pointerX: event.clientX,
      pointerY: event.clientY,
      from,
      last: null,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    const node = panel.current;
    if (!current || !node) return;
    if (!current.handle.hasPointerCapture(event.pointerId)) return;
    const dx = event.clientX - current.pointerX;
    const dy = event.clientY - current.pointerY;
    if (!current.last && Math.hypot(dx, dy) < SLOP) return;
    const room = viewport();
    const { from, edges } = current;
    current.last = edges
      ? resizeChatPlace(from, edges, dx, dy, room)
      : clampChatPlace({ ...from, x: from.x + dx, y: from.y + dy }, room);
    paint(node, current.last);
    current.handle.setAttribute("data-dragging", "");
  };

  const onLostPointerCapture = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    drag.current = null;
    current?.handle.removeAttribute("data-dragging");
    if (current?.last) commit(current.last);
  };

  const keys =
    (gesture: Gesture) =>
    (event: KeyboardEvent<HTMLElement>): void => {
      const arrow = ARROWS[event.key];
      if (!arrow || !active()) return;
      const from = place ?? measured();
      if (!from) return;
      event.preventDefault();
      const step = (event.shiftKey ? 4 : 1) * STEP;
      const [x, y] = arrow;
      const next =
        gesture === "move"
          ? { ...from, x: from.x + x * step, y: from.y + y * step }
          : {
              ...from,
              width: from.width + x * step,
              height: from.height + y * step,
            };
      commit(clampChatPlace(next, viewport()));
      say(spoken(gesture, arrow));
    };

  const pointer = { onPointerMove, onLostPointerCapture };

  return {
    /** For the panel: its place and size, once the owner has set one. */
    panel: {
      "data-placed": place ? "" : undefined,
      style: place
        ? ({
            "--chat-x": `${place.x}px`,
            "--chat-y": `${place.y}px`,
            "--chat-width": `${place.width}px`,
            "--chat-height": `${place.height}px`,
          } as CSSProperties)
        : undefined,
    },
    /** For the header: drag it to move; a double-click puts the panel back. */
    head: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        // Its buttons stay buttons.
        const control = (event.target as Element).closest("button");
        if (control && !control.hasAttribute("data-chat-grip")) return;
        start(event, null);
      },
      ...pointer,
      onDoubleClick: (event: MouseEvent<HTMLElement>) => {
        if (!active() || !place) return;
        if ((event.target as Element).closest("button")) return;
        commit(null);
        say("Chat back in the corner");
      },
    },
    /** For the frame of side and corner handles (`data-edge="n"`, ...). */
    edges: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        const edge = (event.target as HTMLElement).dataset.edge;
        if (edge) start(event, chatEdges(edge));
      },
      ...pointer,
    },
    /** For the move button: the arrow keys move the panel. */
    moveGrip: { "data-chat-grip": "", onKeyDown: keys("move") },
    /** For the resize button: the arrow keys move the right and bottom sides. */
    resizeGrip: { onKeyDown: keys("resize") },
    /** What changed, for a screen reader, briefly. */
    said,
  };
}
