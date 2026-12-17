import "@/test/chat-browser-mocks";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { ClampPage } from "./__tests__/room-message-body-clamp-page";

vi.mock("@/app/chat/actions", () => ({}));

declare module "vitest/browser" {
  interface BrowserCommands {
    serveClampPicture(): Promise<void>;
  }
}

beforeAll(async () => {
  await commands.serveClampPicture();
});

beforeEach(() => {
  render(createElement(ClampPage));
});

it.each([
  ["paragraphs", "room-message-body"],
  ["table", "room-message-body"],
  ["code", "room-message-body"],
  ["image", "room-message-body"],
  ["brief", "soko-bot-brief-body"],
])("collapses a long %s body behind Show more", async (kind, bodyTestId) => {
  const row = page.getByTestId(kind);
  const body = row.getByTestId(bodyTestId);
  const more = row.getByRole("button", { name: "Show more" });
  await expect.element(more).toBeVisible();
  // 16 lines at leading-6, including tables and code in sideways scrollers.
  const cap = 16 * 24;
  expect(body.element().getBoundingClientRect().height).toBeLessThanOrEqual(
    cap + 1,
  );
  await more.click();
  await expect
    .element(row.getByRole("button", { name: "Show less" }))
    .toBeVisible();
  expect(body.element().getBoundingClientRect().height).toBeGreaterThan(
    cap * 2,
  );
});

it.each(["photo", "captioned"])(
  "shows a %s body in full, with no Show more",
  async (kind) => {
    const row = page.getByTestId(kind);
    const body = row.getByTestId("room-message-body").element();
    const picture = body.querySelector("img");
    if (!picture) throw new Error("Missing message picture");
    await picture.decode();
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

    // max-h-80 is 20rem. WebKit's root follows the system text size.
    const cap =
      20 *
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(picture.getBoundingClientRect().height).toBeGreaterThan(cap - 20);
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight + 1);
    expect(row.getByRole("button", { name: "Show more" }).query()).toBeNull();

    // The focus ring must sit inside the body's clipped edge.
    const button = picture.closest("button");
    if (!button) throw new Error("Missing picture button");
    // Earlier cases clicked buttons, so restore keyboard focus modality.
    await userEvent.keyboard("{ArrowDown}");
    button.focus();
    const style = getComputedStyle(button);
    expect(button.matches(":focus-visible")).toBe(true);
    expect(style.outlineStyle).toBe("solid");
    expect(
      Number.parseFloat(style.outlineOffset) +
        Number.parseFloat(style.outlineWidth),
    ).toBe(0);
  },
);
