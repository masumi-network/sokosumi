import { HOUR_PX } from "./calendar-model";

/** A drag and a keyboard nudge both land on the quarter hour. */
export const SNAP_PX = HOUR_PX / 4;
/** A press must travel this far before it is a drag; less is a click. */
export const DRAG_THRESHOLD_PX = 4;
/** Within this many px of the scroller's edge a drag scrolls it. */
export const EDGE_SCROLL_PX = 48;

export type DragMode = "move" | "resize" | "resize-start";

/** A pointer's travel, snapped to the quarter hour. */
export const snapDelta = (dy: number) => Math.round(dy / SNAP_PX) * SNAP_PX;

export const dragStarted = (dx: number, dy: number) =>
  Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX;

/**
 * The block after a drag of `dy` px: a move shifts it, the bottom edge
 * changes its end, the top edge its start; never past the day or under 15
 * minutes.
 */
export function boxAfterDrag(
  mode: DragMode,
  top0: number,
  height0: number,
  dy: number,
  gridHeight: number,
): { top: number; height: number } {
  if (mode === "move") {
    return {
      top: Math.max(0, Math.min(gridHeight - height0, top0 + dy)),
      height: height0,
    };
  }
  if (mode === "resize") {
    return {
      top: top0,
      height: Math.max(SNAP_PX, Math.min(gridHeight - top0, height0 + dy)),
    };
  }
  const bottom = top0 + height0;
  const top = Math.max(0, Math.min(bottom - SNAP_PX, top0 + dy));
  return { top, height: bottom - top };
}

/** A meeting moved by days and quarter hours, kept inside the day. */
export function nudge(
  startHour: number,
  endHour: number,
  minutes: number,
): { startHour: number; endHour: number } {
  const length = endHour - startHour;
  const start = Math.max(0, Math.min(24 - length, startHour + minutes / 60));
  return { startHour: start, endHour: start + length };
}
