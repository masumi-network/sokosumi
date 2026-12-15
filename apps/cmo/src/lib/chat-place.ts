/** Where the owner put the floating chat panel, and how big: viewport px. */
export interface ChatPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room kept between the panel and the window's edge. */
export const CHAT_PLACE_EDGE = 8;
/** Small enough to stay out of the way, big enough for a reply and the composer. */
export const CHAT_MIN_WIDTH = 340;
export const CHAT_MIN_HEIGHT = 380;

/** A stored place, or null when it is missing or not four numbers. */
export function parseChatPlace(raw: string | null): ChatPlace | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { x, y, width, height } = value as Record<string, unknown>;
    const numbers = [x, y, width, height];
    if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) {
      return null;
    }
    return {
      x: x as number,
      y: y as number,
      width: width as number,
      height: height as number,
    };
  } catch {
    return null;
  }
}

const between = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), Math.max(low, high));

/**
 * Keeps the panel whole inside the window: it shrinks to fit first (never
 * under the minimum), then moves in from any edge it crossed.
 */
export function clampChatPlace(
  place: ChatPlace,
  viewport: { width: number; height: number },
): ChatPlace {
  const width = between(
    place.width,
    CHAT_MIN_WIDTH,
    viewport.width - 2 * CHAT_PLACE_EDGE,
  );
  const height = between(
    place.height,
    CHAT_MIN_HEIGHT,
    viewport.height - 2 * CHAT_PLACE_EDGE,
  );
  return {
    x: Math.round(
      between(
        place.x,
        CHAT_PLACE_EDGE,
        viewport.width - width - CHAT_PLACE_EDGE,
      ),
    ),
    y: Math.round(
      between(
        place.y,
        CHAT_PLACE_EDGE,
        viewport.height - height - CHAT_PLACE_EDGE,
      ),
    ),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function sameChatPlace(a: ChatPlace, b: ChatPlace): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

/** Which sides a resize drags: -1 the left or top, 1 the right or bottom. */
export interface ChatEdges {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** The handle's compass name ("n", "se", ...) as the sides it drags. */
export function chatEdges(name: string): ChatEdges {
  return {
    x: name.includes("w") ? -1 : name.includes("e") ? 1 : 0,
    y: name.includes("n") ? -1 : name.includes("s") ? 1 : 0,
  };
}

/**
 * The panel with the dragged sides moved by the pointer: the opposite sides
 * stay put, so a side stops at the minimum size or the window's edge.
 */
export function resizeChatPlace(
  from: ChatPlace,
  edges: ChatEdges,
  dx: number,
  dy: number,
  viewport: { width: number; height: number },
): ChatPlace {
  const [x, width] = side(
    from.x,
    from.width,
    edges.x,
    dx,
    CHAT_MIN_WIDTH,
    viewport.width,
  );
  const [y, height] = side(
    from.y,
    from.height,
    edges.y,
    dy,
    CHAT_MIN_HEIGHT,
    viewport.height,
  );
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function side(
  start: number,
  size: number,
  edge: -1 | 0 | 1,
  delta: number,
  min: number,
  room: number,
): [number, number] {
  if (edge === 1) {
    return [start, between(size + delta, min, room - start - CHAT_PLACE_EDGE)];
  }
  if (edge === -1) {
    const end = start + size;
    const next = between(start + delta, CHAT_PLACE_EDGE, end - min);
    return [next, end - next];
  }
  return [start, size];
}
