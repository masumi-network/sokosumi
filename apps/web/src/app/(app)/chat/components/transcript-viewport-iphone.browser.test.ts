import "@/test/chat-browser-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";

import {
  distanceFromEnd,
  openTranscript,
  rowTop,
  scroller,
} from "./__tests__/transcript-browser";

vi.mock("@/app/chat/actions", () => ({}));

async function behaviorPage() {
  // TanStack caches iOS detection on first use, so this needs an isolated file.
  const agent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    );
  onTestFinished(() => agent.mockRestore());
  await page.viewport(402, 714);
  openTranscript("?behavior");
  // The opening range uses estimated sizes until deep overscan mounts the boundary.
  await expect.element(page.getByTestId("load-older")).toBeInTheDocument();
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
  await expect
    .poll(
      () =>
        document.querySelector('[data-message-id="msg-039"]') !== null &&
        distanceFromEnd() < 1,
    )
    .toBe(true);
}
async function scrollToOffset(offset: number) {
  scroller().scrollTop = offset;
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
}
it("preserves the reading row when an older page replaces its loading boundary", async () => {
  await behaviorPage();
  await scrollToOffset(0);
  await expect.poll(() => rowTop("msg-000")).toBeLessThan(100);
  const before = rowTop("msg-000");
  await page.getByTestId("load-older").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-row-count"))
    .toBe("70");
  await expect
    .poll(() => page.getByText("Message -1", { exact: true }).elements().length)
    .toBe(1);
  await expect.poll(() => rowTop("msg-000")).toBeCloseTo(before, 0);
  await expect
    .poll(() => page.getByTestId("load-older").elements().length)
    .toBe(0);
});

it("follows streaming growth at the live edge", async () => {
  await behaviorPage();
  const before = scroller().scrollHeight;
  await page.getByTestId("stream").click();
  await expect
    .poll(() => scroller().scrollHeight)
    .toBeGreaterThan(before + 300);
  await expect.poll(() => distanceFromEnd()).toBeLessThan(1);
  expect(
    document.querySelector<HTMLElement>('[data-message-id="msg-039"]')
      ?.innerText,
  ).toContain("Streaming line");
});

it("preserves a surviving message when history prepends", async () => {
  await behaviorPage();
  await scrollToOffset(420);
  await expect.poll(() => rowTop("msg-010")).toBeLessThan(200);
  const before = rowTop("msg-010");
  await page.getByTestId("prepend").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-row-count"))
    .toBe("70");
  await expect
    .poll(() => page.getByText("Message -1", { exact: true }).elements().length)
    .toBe(1);
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
});

it("keeps the reading row in place when older history arrives during an iOS touch", async () => {
  // A page can finish while the finger is still down. Both the live gesture
  // and the settled insertion must retain the reading row. This simulates
  // touch state, not physical device inertia.
  await behaviorPage();
  const element = scroller();
  await scrollToOffset(420);
  await expect.poll(() => rowTop("msg-010")).toBeLessThan(200);
  const before = rowTop("msg-010");
  element.dispatchEvent(new TouchEvent("touchstart"));
  await page.getByTestId("prepend").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-row-count"))
    .toBe("70");
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
  expect(page.getByText("Message -1", { exact: true }).elements().length).toBe(
    0,
  );
  element.dispatchEvent(new TouchEvent("touchend"));
  await expect
    .poll(() => page.getByText("Message -1", { exact: true }).elements().length)
    .toBe(1);
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
  await page.getByTestId("restore").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-generation"))
    .toBe("1");
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
});

it("keeps history in place during streaming and restores its measured position on remount", async () => {
  await behaviorPage();
  await scrollToOffset(420);
  await expect.poll(() => rowTop("msg-010")).toBeLessThan(200);
  const before = rowTop("msg-010");
  await page.getByTestId("stream").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-streaming"))
    .toBe("true");
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
  await page.getByTestId("restore").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-generation"))
    .toBe("1");
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
});

it("keeps streaming responsive when older history arrives during a touch", async () => {
  await behaviorPage();
  const element = scroller();
  const heightBefore = element.scrollHeight;
  element.dispatchEvent(new TouchEvent("touchstart"));
  await page.getByTestId("prepend").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-row-count"))
    .toBe("70");
  await page.getByTestId("stream").click();
  await expect
    .poll(
      () =>
        document.querySelector<HTMLElement>('[data-message-id="msg-039"]')
          ?.innerText,
    )
    .toContain("Streaming line");
  element.dispatchEvent(new TouchEvent("touchend"));
  await expect
    .poll(() => element.scrollHeight)
    .toBeGreaterThan(heightBefore + 1000);
  await expect.poll(() => distanceFromEnd()).toBeLessThan(1);
});

it("keeps following latest when streaming resumes after a cancelled touch", async () => {
  await behaviorPage();
  const element = scroller();
  const heightBefore = element.scrollHeight;
  element.dispatchEvent(new TouchEvent("touchstart"));
  element.dispatchEvent(new TouchEvent("touchcancel"));
  await page.getByTestId("stream").click();
  await expect
    .poll(
      () =>
        document.querySelector<HTMLElement>('[data-message-id="msg-039"]')
          ?.innerText,
    )
    .toContain("Streaming line");
  await expect
    .poll(() => element.scrollHeight)
    .toBeGreaterThan(heightBefore + 300);
  await expect.poll(() => distanceFromEnd()).toBeLessThan(1);
});

it("tells the room when the reader leaves the end and comes back", async () => {
  await behaviorPage();
  await expect
    .poll(() => document.body.getAttribute("data-at-end"))
    .toBe("true");
  await scrollToOffset(0);
  await expect
    .poll(() => document.body.getAttribute("data-at-end"))
    .toBe("false");
  scroller().scrollTo(0, scroller().scrollHeight);
  await expect
    .poll(() => document.body.getAttribute("data-at-end"))
    .toBe("true");
});

it("waits for scrolling to settle after touch release before inserting older rows", async () => {
  await behaviorPage();
  const element = scroller();
  expect(getComputedStyle(element).flexDirection).toBe("column");
  await scrollToOffset(420);
  await expect.poll(() => rowTop("msg-010")).toBeLessThan(200);
  element.dispatchEvent(new TouchEvent("touchstart"));
  await page.getByTestId("prepend").click();
  await expect
    .poll(() => document.querySelector("nav")?.getAttribute("data-row-count"))
    .toBe("70");
  // Continued native offset changes after release stand in for deceleration.
  {
    element.dispatchEvent(new TouchEvent("touchend"));
    for (let frame = 0; frame < 8; frame += 1) {
      element.scrollTop += 1;
      // elapsed-time: deceleration keeps moving the offset after release.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  expect(page.getByText("Message -1", { exact: true }).elements().length).toBe(
    0,
  );
  const before = rowTop("msg-010");
  await expect
    .poll(() => page.getByText("Message -1", { exact: true }).elements().length)
    .toBe(1);
  await expect.poll(() => rowTop("msg-010")).toBeCloseTo(before, 0);
});
