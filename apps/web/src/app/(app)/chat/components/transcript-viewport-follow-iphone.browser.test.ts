import "@/test/chat-browser-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import { mountChatPage } from "./__tests__/mount-chat-page";

import { renderFollowPage } from "./__tests__/transcript-viewport-follow-page";

vi.mock("@/app/chat/actions", () => ({}));

it("keeps an iPhone reader near the end at their distance when the composer grows while a correction is held", async () => {
  // TanStack caches iOS detection on first use, so this needs an isolated file.
  const agent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    );
  onTestFinished(() => agent.mockRestore());
  await page.viewport(402, 714);
  mountChatPage(() => renderFollowPage({ messageCount: 30 }));
  await expect
    .poll(() => {
      const scroller = document.querySelector<HTMLElement>(".overflow-y-auto");
      const row5 = scroller?.querySelector<HTMLElement>('[data-index="5"]');
      return (
        document.body.dataset.atEnd === "true" &&
        scroller !== null &&
        row5 != null &&
        row5.getBoundingClientRect().bottom <=
          scroller.getBoundingClientRect().top
      );
    })
    .toBe(true);
  const frames = async (count: number) => {
    for (let frame = 0; frame < count; frame += 1)
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => setTimeout(resolve, 0)),
      );
  };
  const scroller = document.querySelector<HTMLElement>(".overflow-y-auto")!;
  const fromEnd = () =>
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  const click = (testId: string) =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();
  await frames(6);
  scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 100;
  await frames(6);

  const row5 = scroller.querySelector<HTMLElement>('[data-index="5"]')!;
  expect(row5.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    scroller.getBoundingClientRect().top,
  );
  // A finger is down: the virtualizer holds corrections until it lifts.
  scroller.dispatchEvent(new TouchEvent("touchstart"));
  click("grow-older");
  await frames(6);
  click("type-line");
  await frames(6);
  scroller.dispatchEvent(new TouchEvent("touchend"));
  // elapsed-time: past TanStack's post-touch grace, then the flush.
  await new Promise((resolve) => setTimeout(resolve, 600));
  await frames(6);

  expect(Math.round(fromEnd())).toBe(100);
});
