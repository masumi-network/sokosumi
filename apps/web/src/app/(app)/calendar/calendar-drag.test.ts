import { describe, expect, it } from "vitest";
import {
  boxAfterDrag,
  DRAG_THRESHOLD_PX,
  dragStarted,
  nudge,
  SNAP_PX,
  snapDelta,
} from "./calendar-drag";

describe("calendar drag maths", () => {
  it("snaps travel to the quarter hour", () => {
    expect(snapDelta(0)).toBe(0);
    expect(snapDelta(SNAP_PX * 0.4)).toBe(0);
    expect(snapDelta(SNAP_PX * 0.6)).toBe(SNAP_PX);
    expect(snapDelta(-SNAP_PX * 2.2)).toBe(-SNAP_PX * 2);
  });

  it("is a click until the press travels more than the threshold", () => {
    expect(dragStarted(DRAG_THRESHOLD_PX, 0)).toBe(false);
    expect(dragStarted(0, DRAG_THRESHOLD_PX + 1)).toBe(true);
    expect(dragStarted(-DRAG_THRESHOLD_PX - 1, 0)).toBe(true);
  });

  it("moves a block inside the day", () => {
    expect(boxAfterDrag("move", 100, 44, 22, 1056)).toEqual({
      top: 122,
      height: 44,
    });
    expect(boxAfterDrag("move", 100, 44, -500, 1056).top).toBe(0);
    expect(boxAfterDrag("move", 100, 44, 5000, 1056).top).toBe(1056 - 44);
  });

  it("resizes from the bottom and the top, never under 15 minutes", () => {
    expect(boxAfterDrag("resize", 100, 44, 22, 1056)).toEqual({
      top: 100,
      height: 66,
    });
    expect(boxAfterDrag("resize", 100, 44, -999, 1056).height).toBe(SNAP_PX);
    expect(boxAfterDrag("resize-start", 100, 44, -22, 1056)).toEqual({
      top: 78,
      height: 66,
    });
    // The top edge stops 15 minutes above the bottom edge.
    expect(boxAfterDrag("resize-start", 100, 44, 999, 1056)).toEqual({
      top: 144 - SNAP_PX,
      height: SNAP_PX,
    });
  });

  it("nudges by quarter hours and keeps the meeting inside the day", () => {
    expect(nudge(10, 11, 15)).toEqual({ startHour: 10.25, endHour: 11.25 });
    expect(nudge(0, 1, -15)).toEqual({ startHour: 0, endHour: 1 });
    expect(nudge(23, 24, 15)).toEqual({ startHour: 23, endHour: 24 });
  });
});
