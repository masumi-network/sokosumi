/**
 * Real-layout chat viewport regressions: Seen by overhang, older history,
 * streaming growth and measured position restoration.
 *
 * The overhang regression is SOKOSUMI-SF / SOKOSUMI-SE, "Maximum update depth
 * exceeded" on a phone, thrown from the viewport's scroll-margin effect.
 *
 * The newest message carries the Seen by faces, and below `md` their touch
 * target hangs a couple of pixels past the list's bottom padding. WebKit adds
 * what overhangs the end of a reversed scroller to its `scrollHeight`;
 * Chromium does not. The viewport reads its top-based offset from
 * `scrollHeight`, so the scroll margin was two pixels larger while the newest
 * row was mounted. At the offset where that row leaves the overscan the two
 * chased each other: the margin dropped, the range took the row back, the
 * margin grew, the range dropped it again.
 *
 * WebKit counts the overhang at phone widths.
 */
import "@/test/chat-browser-mocks";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { walk } from "./__tests__/render-transcript-page";

import {
  distanceFromEnd,
  openTranscript,
  rowTop,
  scroller,
} from "./__tests__/transcript-browser";

vi.mock("@/app/chat/actions", () => ({}));

it("keeps its scroll margin still while the newest row, Seen by faces and all, leaves the overscan", async () => {
  await page.viewport(402, 714);
  openTranscript("");
  const result = await walk();
  // The walk started from the state that loops: newest row and its faces up.
  expect(result.newestRowMountedAtStart).toBe(true);
  expect(result.seenByMountedAtStart).toBe(true);
  expect(result.error).toBeNull();
  // It got as far as the row leaving, which is where it used to loop.
  expect(result.newestRowMountedAtEnd).toBe(false);
}, 90_000);

/** Where the divider's row and the scroller's height stand, in px. */
function dividerGeometry() {
  const scroller = document.querySelector<HTMLElement>(".overflow-y-auto");
  const row = document
    .querySelector('[role="separator"]')
    ?.closest<HTMLElement>("[data-index]");
  return scroller && row
    ? {
        top:
          row.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top,
        height: scroller.clientHeight,
      }
    : null;
}

async function dividerPage() {
  await page.viewport(402, 714);
  openTranscript("?divider");
  await expect
    .poll(() => document.querySelector('[role="separator"]'))
    .toBeTruthy();
}
it("opens at the Unread divider a third of the way down, with read messages above it", async () => {
  await dividerPage();
  await expect
    .poll(() => {
      const geometry = dividerGeometry();
      return geometry ? Math.abs(geometry.top - geometry.height / 3) : null;
    })
    .toBeLessThan(2);
  // Read messages Core sends above the divider are on screen.
  expect(rowTop("win-001")).toBeGreaterThanOrEqual(0);
  // Above the end: Jump to latest is offered.
  expect(
    page.getByRole("button", { name: "Jump to latest" }).elements().length,
  ).toBe(1);
});

it("tells the room it opened above the end, and never that it was at it", async () => {
  await dividerPage();
  await expect
    .poll(() => document.body.getAttribute("data-at-end"))
    .toBe("false");
  await expect
    .poll(() => {
      const geometry = dividerGeometry();
      return geometry ? Math.abs(geometry.top - geometry.height / 3) : null;
    })
    .toBeLessThan(2);
  expect(document.body.getAttribute("data-was-at-end")).toBeNull();
});

it.each(["short", "empty"])(
  "tells the room it is at the end of a list that never scrolls (%s)",
  async (mode) => {
    await page.viewport(402, 714);
    openTranscript("?" + mode);
    await expect.poll(() => document.body.dataset.atEnd).toBe("true");
  },
);

it("reaches the newest page through the gap row below a long unread run", async () => {
  await dividerPage();
  await expect.poll(() => dividerGeometry()?.top ?? Infinity).toBeLessThan(400);
  const element = scroller();
  // Wait for the opening to stop holding the divider in place.
  for (let frame = 0; frame < 10; frame++)
    await new Promise(requestAnimationFrame);
  // Read down through the window until the gap row comes into view.
  await expect
    .poll(async () => {
      element.scrollTop += 300;
      await new Promise(requestAnimationFrame);
      return (
        document.querySelector('[data-testid="gap-row"]')?.checkVisibility() ??
        false
      );
    })
    .toBe(true);
  const gap = page.getByTestId("gap-row").element().getBoundingClientRect();
  const lastWindowRow = document
    .querySelector('[data-message-id="win-032"]')
    ?.getBoundingClientRect();
  const firstHeadRow = document
    .querySelector('[data-message-id="msg-000"]')
    ?.getBoundingClientRect();
  expect(lastWindowRow && gap && lastWindowRow.y < gap.y).toBe(true);
  expect(firstHeadRow && gap && gap.y < firstHeadRow.y).toBe(true);
});

it("jumps to latest from the Unread divider", async () => {
  await dividerPage();
  await expect.poll(() => dividerGeometry()?.top ?? Infinity).toBeLessThan(400);
  await page.getByRole("button", { name: "Jump to latest" }).click();
  await expect.poll(() => distanceFromEnd()).toBeLessThan(1);
  await expect
    .poll(() => document.querySelectorAll('[data-message-id="msg-039"]').length)
    .toBe(1);
  await expect
    .poll(
      () =>
        page.getByRole("button", { name: "Jump to latest" }).elements().length,
    )
    .toBe(0);
});

it("follows arrivals once the reader has scrolled down from the Unread divider to the end", async () => {
  await dividerPage();
  await expect
    .poll(() => {
      const geometry = dividerGeometry();
      return geometry ? Math.abs(geometry.top - geometry.height / 3) : null;
    })
    .toBeLessThan(2);
  // The opening holds the divider in place for a few settled frames.
  {
    for (let frame = 0; frame < 10; frame += 1)
      await new Promise(requestAnimationFrame);
  }
  // Read down by hand, not through Jump to latest.
  await expect
    .poll(async () => {
      scroller().scrollTo(0, scroller().scrollHeight);
      return distanceFromEnd();
    })
    .toBeLessThan(1);
  await expect
    .poll(() => document.body.getAttribute("data-at-end"))
    .toBe("true");
  await page.getByTestId("arrive").click();
  await expect
    .poll(() => document.querySelectorAll('[data-message-id="arrival"]').length)
    .toBe(1);
  await expect.poll(() => distanceFromEnd()).toBeLessThan(1);
});
