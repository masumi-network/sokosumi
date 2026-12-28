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

// The caps are rem. WebKit's default root is under 16px, where shorter lines
// let a body fit that a phone would fold.
beforeEach(() => {
  const { style } = document.documentElement;
  const previous = style.fontSize;
  style.fontSize = "16px";
  return () => {
    style.fontSize = previous;
  };
});

it.each([
  ["paragraphs", "room-message-body"],
  ["table", "room-message-body"],
  ["code", "room-message-body"],
  ["image", "room-message-body"],
  ["brief", "soko-bot-brief-body"],
] as const)(
  "collapses a long %s body behind Show more",
  async (kind, bodyTestId) => {
    render(createElement(ClampPage, { kind }));
    const body = page.getByTestId(bodyTestId);
    const more = page.getByRole("button", { name: "Show more" });
    await expect.element(more).toBeVisible();
    // 32 lines at leading-6 on a phone and 16 above it, including tables and
    // code in sideways scrollers.
    const cap = (window.innerWidth < 768 ? 32 : 16) * 24;
    expect(body.element().getBoundingClientRect().height).toBeLessThanOrEqual(
      cap + 1,
    );
    // Distinguish a lost browser click from a row that received it but stayed collapsed.
    const clicked = vi.fn();
    more.element().addEventListener("click", clicked);
    await more.click();
    expect(clicked).toHaveBeenCalledOnce();
    await expect
      .element(page.getByRole("button", { name: "Show less" }))
      .toBeVisible();
    expect(body.element().getBoundingClientRect().height).toBeGreaterThan(
      cap * 2,
    );
  },
);

it("shows an ordinary answer whole on a phone and on a desktop", async () => {
  const { innerWidth, innerHeight } = window;
  render(createElement(ClampPage, { kind: "reply" }));
  const body = page.getByTestId("room-message-body");
  const more = page.getByRole("button", { name: "Show more" });
  try {
    for (const width of [375, 1440]) {
      await page.viewport(width, 812);
      await expect.element(body).toBeVisible();
      await expect.element(more).not.toBeInTheDocument();
      const { scrollHeight, clientHeight } = body.element();
      expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
    }
  } finally {
    await page.viewport(innerWidth, innerHeight);
  }
});

it.each(["photo", "captioned"] as const)(
  "shows a %s body in full, with no Show more",
  async (kind) => {
    render(createElement(ClampPage, { kind }));
    const body = page.getByTestId("room-message-body").element();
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
    expect(page.getByRole("button", { name: "Show more" }).query()).toBeNull();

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
