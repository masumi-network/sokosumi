import "@/test/chat-browser-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import { mountChatPage } from "./__tests__/mount-chat-page";

import { renderFollowPage } from "./__tests__/transcript-viewport-follow-page";

vi.mock("@/app/chat/actions", () => ({}));

async function openRoom(width: number, height: number, messageCount = 40) {
  await page.viewport(width, height);
  onTestFinished(() => {
    delete document.body.dataset.atEnd;
  });
  mountChatPage(() => renderFollowPage({ messageCount }));
  await expect.poll(() => document.body.dataset.atEnd).toBe("true");
}

function click(id: string) {
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click();
}

const overhang = () => {
  const scroller = document.querySelector<HTMLElement>(".overflow-y-auto");
  const composer = document.querySelector<HTMLElement>(
    "[data-room-composer-fade]",
  )?.nextElementSibling;
  const rows = [
    ...(scroller?.querySelectorAll<HTMLElement>("[data-index]") ?? []),
  ];
  const newest = rows.sort(
    (a, b) => Number(b.dataset.index) - Number(a.dataset.index),
  )[0];
  return composer instanceof HTMLElement && newest
    ? Math.round(
        newest.getBoundingClientRect().bottom -
          composer.getBoundingClientRect().top,
      )
    : null;
};

function expectVisible(step: string) {
  const distance = overhang();
  expect(distance, step).not.toBeNull();
  expect(distance, step).toBeLessThanOrEqual(0);
}

it.each([
  ["desktop", "send", { width: 1400, height: 900 }],
  ["phone", "send", { width: 402, height: 714 }],
  ["desktop", "send-then-clear", { width: 1400, height: 900 }],
  ["desktop", "clear-then-send", { width: 1400, height: 900 }],
])(
  "keeps the newest message above the composer while a draft grows and after it is sent (%s, %s)",
  async (_viewportName, sendTestId, viewport) => {
    await openRoom(viewport.width, viewport.height);
    const settle = async () => {
      for (let frame = 0; frame < 6; frame += 1)
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => setTimeout(resolve, 0)),
        );
    };

    await settle();
    for (let line = 2; line <= 5; line++) {
      click("type-line");
      await settle();
      expectVisible(`draft ${line} lines`);
    }
    click(sendTestId);
    await settle();
    expectVisible("sent");
  },
);
it.each([[2000], [1504], [1216]])(
  "keeps the newest message above the composer when a panel docks and closes (%ipx)",
  async (width) => {
    // Enough history that rows above the window stay unmounted.
    await openRoom(width, 900, 300);
    const frames = async () => {
      for (let frame = 0; frame < 6; frame += 1)
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => setTimeout(resolve, 0)),
        );
    };
    // The panel slide starts after layout: let it start, end, then measure.
    // A slide replaced mid-way rejects `finished`; it has ended all the same.
    const settle = async () => {
      await frames();
      await Promise.allSettled(
        document.getAnimations().map((animation) => animation.finished),
      );
      await frames();
    };
    await settle();
    for (const state of ["docked", "closed"]) {
      click("toggle-panel");
      await settle();
      click("refresh-rows");
      await settle();
      expectVisible(state);
    }
  },
);
