/**
 * Opening a docked side panel (thread, threads, pinned, members) moves the
 * room's 56rem content column (transcript, composer) as little as it can: it
 * keeps its left edge while it fits beside the panel, moves left only as far as
 * it must, narrows only at the pane edge, and slides there instead of jumping.
 * The header stays outside the column and spans the room beside the panel; its
 * title holds still and its actions move with the panel, which slides in from
 * the pane's edge and back out. Needs real layout.
 */
import { expect, it, onTestFinished } from "vitest";
import { commands, page } from "vitest/browser";
import { mountChatPage } from "./__tests__/mount-chat-page";
import { renderRoomPanelSlidePage } from "./__tests__/use-room-panel-slide-page";

declare module "vitest/browser" {
  interface BrowserCommands {
    setReducedMotion(reduce: boolean): Promise<void>;
  }
}

// Observe after the room's own observer, in the same layout pass. Waiting two
// frames can miss the whole 200ms slide on a loaded browser.
function afterPanelChange() {
  return new Promise<void>((resolve) => {
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(document.documentElement);
  });
}

async function openRoom(
  paneWidth: number,
  reducedMotion = false,
  headerAtMount = true,
) {
  await page.viewport(paneWidth, 800);
  if (reducedMotion) {
    await commands.setReducedMotion(true);
    onTestFinished(() => commands.setReducedMotion(false));
  }
  mountChatPage(() =>
    renderRoomPanelSlidePage({ headerAtMount, afterPanelChange }),
  );
  await expect.element(page.getByTestId("composer")).toBeInTheDocument();
  // Let the first ResizeObserver delivery record the closed column before docking.
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
}

/** Every slide has finished. */
async function settled() {
  await expect
    .poll(() => {
      const { list, composer, actions } = window.columns();
      return [list, composer, actions, window.panelSlot()].every(
        (box) => !box?.slideFrom,
      );
    })
    .toBe(true);
}

/** Where the column rule puts the column: centred when closed, else
 * kept or moved left only as far as the panel needs. */
function expected(pane: number, panel: number, column: number) {
  const centred = Math.max(0, (pane - column) / 2);
  const left = Math.max(0, Math.min(centred, pane - panel - column));
  return { centred, left, width: Math.min(column, pane - panel - left) };
}

/** Layout lengths round to whole pixels. */
function expectPx(actual: number, wanted: number) {
  expect(Math.abs(actual - wanted)).toBeLessThanOrEqual(1);
}

it.each([
  [2336, 420], // the gutter holds the panel: no move
  [1504, 420], // moves part of the way, not the full re-centre
  [1504, 320], // members: narrower panel, smaller move
  [1216, 420], // less than 56rem beside the panel: fills it
])(
  "a %ipx pane with a %ipx panel moves the column as little as it can",
  async (pane, panel) => {
    await openRoom(pane);
    const closed = window.columns();
    const want = expected(pane, panel, closed.maxWidth);
    for (const column of [closed.list, closed.composer]) {
      expectPx(column.left, want.centred);
      expectPx(column.width, closed.maxWidth);
    }
    expectPx(closed.header.left, 0);
    expectPx(closed.header.width, pane);

    await window.setPanel(panel);
    const open = window.columns();
    for (const column of [open.list, open.composer]) {
      expectPx(column.left, want.left);
      expectPx(column.width, want.width);
    }
    expectPx(open.header.left, 0);
    expectPx(open.header.width, pane - panel);
    // Transcript and composer slide together, from where they were. The
    // header's left edge never moves, so it has nothing to slide.
    const moved = closed.composer.left - open.composer.left;
    const slide = moved === 0 ? null : `translateX(${moved}px)`;
    expect(open.composer.slideFrom).toBe(slide);
    expect(open.list.slideFrom).toBe(slide);
    expect(open.header.slideFrom).toBeNull();
    // The actions cross the whole panel, however little the column moved.
    expectPx(closed.actions.left - open.actions.left, panel);
    expect(open.actions.slideFrom).toBe(`translateX(${panel}px)`);
    // The panel comes in by the same distance, so the gap holds.
    const docked = window.panelSlot();
    expect(docked?.slideFrom).toBe(`translateX(${panel}px)`);

    // Let the browser paint the opening slide before reversing it.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await window.setPanel(null);
    const reopened = window.columns();
    expect(reopened.composer.left).toBe(closed.composer.left);
    expect(reopened.actions.left).toBe(closed.actions.left);
    expect(reopened.actions.slideFrom).not.toBeNull();
    // The room takes the width at once while the panel slides out over it.
    expectPx(reopened.header.width, pane);
    const leaving = window.panelSlot();
    expect(leaving?.slideFrom).not.toBeNull();
    await expect.poll(() => window.panelSlot() === null).toBe(true);
  },
  60_000,
);

it("does not slide under reduced motion", async () => {
  await openRoom(1504, true);
  await window.setPanel(420);
  const open = window.columns();
  expectPx(open.composer.left, expected(1504, 420, open.maxWidth).left);
  expect(open.composer.slideFrom).toBeNull();
  expect(open.actions.slideFrom).toBeNull();
  const docked = window.panelSlot();
  expect(docked?.slideFrom).toBeNull();
  await window.setPanel(null);
  expect(window.panelSlot()).toBeNull();
}, 60_000);

it("does not slide when the window resizes", async () => {
  await openRoom(1504);
  await window.setPanel(420);
  await expect
    .poll(() => window.columns().composer.slideFrom === null)
    .toBe(true);
  await page.viewport(1400, 800);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const resized = window.columns();
  expectPx(resized.composer.left, expected(1400, 420, resized.maxWidth).left);
  expect(resized.composer.slideFrom).toBeNull();
  expect(resized.actions.slideFrom).toBeNull();
}, 60_000);

it.each([
  [420, 320],
  [320, 420],
])(
  "swaps a %ipx panel for a %ipx one without sliding anything",
  async (first, second) => {
    await openRoom(1504);
    await window.setPanel(first);
    await settled();
    await window.setPanel(second);

    const swapped = window.columns();
    const slot = window.panelSlot();
    expectPx(slot?.width ?? 0, second);
    expectPx(swapped.header.width, 1504 - second);
    expect(slot?.slideFrom).toBeNull();
    expect(swapped.actions.slideFrom).toBeNull();
    expect(swapped.list.slideFrom).toBeNull();
    expect(swapped.composer.slideFrom).toBeNull();
  },
  60_000,
);

it("finishes closing while the room keeps rendering", async () => {
  await openRoom(1504);
  await window.setPanel(420);
  await settled();
  await window.setPanel(null);
  // Faster than the 200ms slide, for longer than it, as a stream does.
  for (let renders = 0; renders < 10; renders += 1) {
    window.rerender();
    // elapsed-time: renders arrive while the 200ms slide runs.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(window.panelSlot()).toBeNull();
}, 60_000);

it("slides in again after closing", async () => {
  await openRoom(1504);
  await window.setPanel(420);
  await settled();
  await window.setPanel(null);
  await expect.poll(() => window.panelSlot() === null).toBe(true);
  await settled();

  await window.setPanel(420);
  const open = window.columns();
  const slot = window.panelSlot();
  expect(open.actions.slideFrom).toBe("translateX(420px)");
  expect(slot?.slideFrom).toBe("translateX(420px)");
}, 60_000);

it("slides the actions of a header that mounted after the room", async () => {
  await openRoom(1504, false, false);
  await window.setHeader(true);

  await window.setPanel(420);
  const open = window.columns();
  expect(open.actions.slideFrom).toBe("translateX(420px)");
}, 60_000);

it("still slides after the column body remounts", async () => {
  await openRoom(1504);
  const before = window.composerNode();
  await window.setOverlay(true);
  expect(window.composerNode()).not.toBe(before);

  await window.setPanel(420);
  const open = window.columns();
  expect(open.composer.slideFrom).not.toBeNull();
  expect(open.list.slideFrom).toBe(open.composer.slideFrom);
  expect(open.actions.slideFrom).toBe("translateX(420px)");
}, 60_000);
