import "@/test/chat-browser-mocks";
import { renderToString } from "react-dom/server";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { commands, page } from "vitest/browser";
import {
  hydratePicturePage,
  PICTURE_URL,
  PicturePage,
} from "./__tests__/room-message-seen-by-picture-page";

vi.mock("@/app/chat/actions", () => ({}));

declare module "vitest/browser" {
  interface BrowserCommands {
    serveReceiptPicture(url: string): Promise<void>;
  }
}

beforeAll(() => commands.serveReceiptPicture(PICTURE_URL));

it.each([
  ["desktop", { width: 1280, height: 800 }, null],
  ["phone", { width: 402, height: 714 }, null],
  ["phone with enlarged text", { width: 402, height: 714 }, "20px"],
])(
  "preserves layout and picture taps when read state arrives (%s)",
  async (_width, viewport, rootFontSize) => {
    await page.viewport(viewport.width, viewport.height);
    const host = document.createElement("div");
    host.id = "fixture";
    host.innerHTML = renderToString(<PicturePage />);
    document.body.append(host);
    onTestFinished(() => {
      host.remove();
      document.documentElement.style.removeProperty("font-size");
      delete document.body.dataset.hydrated;
      delete document.body.dataset.hydrationError;
    });
    await Promise.all(
      [...host.querySelectorAll("img")].map((image) => image.decode()),
    );
    if (rootFontSize) document.documentElement.style.fontSize = rootFontSize;
    const scroller = document.querySelector<HTMLElement>(".overflow-y-auto")!;
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    const measure = () => {
      const row = document.querySelector('[data-row="newest"]')!;

      return {
        height: row.getBoundingClientRect().height,
        scrollHeight: scroller.scrollHeight,
        scrollTop: scroller.scrollTop,
        previousTop: document
          .getElementById("previous-message")!
          .getBoundingClientRect().top,
      };
    };
    const initial = measure();
    expect(initial.height).toBeGreaterThan(100);
    const root = hydratePicturePage();
    onTestFinished(() => root.unmount());
    await expect.poll(() => document.body.dataset.hydrated).toBe("true");
    await page.getByRole("button", { name: "Deliver read state" }).click();
    await expect.element(page.getByTestId("room-seen-by-line")).toBeVisible();
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    expect(measure()).toEqual(initial);
    expect(document.body.dataset.hydrationError).toBeUndefined();
    const faces = document.querySelector('[data-testid="room-seen-by-line"]')!;
    const picture = document.querySelector('[data-row="newest"] img')!;
    const f = faces.getBoundingClientRect();
    const p = picture.getBoundingClientRect();
    const after = getComputedStyle(faces, "::after");
    const isPhone = after.display !== "none";
    const top = isPhone ? f.top + Number.parseFloat(after.top) : f.top;
    const bottom = isPhone
      ? f.bottom - Number.parseFloat(after.bottom)
      : f.bottom;
    const content = document
      .querySelector(".overflow-y-clip")!
      .getBoundingClientRect();

    const bounds = scroller.getBoundingClientRect();
    const visibleTargetHeight =
      Math.min(bottom, content.bottom, bounds.bottom) -
      Math.max(top, content.top, bounds.top);
    expect(f.top - p.bottom).toBeGreaterThanOrEqual(0);
    expect(top - p.bottom).toBeGreaterThanOrEqual(0);
    expect(
      document
        .elementFromPoint(Math.min(f.right, p.right) - 4, p.bottom - 1)
        ?.closest('[data-testid="room-seen-by-line"]'),
    ).toBeFalsy();
    if (isPhone) expect(visibleTargetHeight).toBeGreaterThanOrEqual(24);
  },
);
