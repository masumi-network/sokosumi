/**
 * Switching to a room painted from the retained transcript opens it at the
 * live edge from its first frame: the room's rows in view, and no
 * "Jump to latest" while the reader never left the newest message.
 *
 * The bug: the viewport's first range was computed at offset 0 with no
 * scroller size, so the rows mounted a render after the open scrolled to the
 * end. Rows taller than their estimate (result cards, images) left the first
 * frames blank or on older messages under "Jump to latest". Rows growing at
 * the live edge flashed the control while the scroll correction was clamped.
 */
import "@/test/chat-browser-mocks";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { mountChatPage } from "./__tests__/mount-chat-page";

import {
  type RoomSwitchFrame,
  renderSwitchPage,
} from "./__tests__/render-switch-page";

vi.mock("@/app/chat/actions", () => ({}));

/** Rooms visited in order: first visits, then revisits from the cache. */
const VISITS = ["b", "a", "b", "a"];
/** About a second and a half of frames per visit. */
const FRAMES_PER_VISIT = 90;

async function visitRooms(query: string) {
  await page.viewport(1280, 800);
  mountChatPage(() => renderSwitchPage(query));
  await expect
    .poll(() => document.querySelector('[data-message-id^="a-"]'))
    .toBeTruthy();
  const visits: RoomSwitchFrame[][] = [];
  for (const room of VISITS)
    visits.push(await window.switchRoom(room, FRAMES_PER_VISIT));
  return visits;
}
it.each([
  ["rows taller than their estimate", "tall"],
  ["previews that grow after mount", "previews"],
  ["both, then a mount refresh", "tall&previews&refresh"],
])(
  "opens each room at the live edge (%s)",
  async (_name, query) => {
    const visits = await visitRooms(query);
    const offEdge = visits.flatMap((frames, visit) =>
      frames
        // Frame 0 is sampled before the switch commits.
        .slice(1)
        .filter((frame) => frame.rowsInView === 0 || frame.jumpToLatest)
        .map((frame) => ({ visit, ...frame })),
    );
    expect(offEdge).toEqual([]);
    for (const frames of visits) {
      expect(frames.at(-1)?.distanceFromEnd).toBeLessThan(2);
    }
  },
  60_000,
);
