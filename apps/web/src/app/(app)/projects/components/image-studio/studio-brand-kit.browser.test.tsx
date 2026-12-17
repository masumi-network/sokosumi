import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../../../messages/en.json";
import { StudioBrandKitDialog } from "./studio-brand-kit";

vi.mock("@/lib/actions/image-studio/brand-kit", () => ({
  findStudioWebsiteLogo: vi.fn(),
  getStudioBrandKit: vi.fn().mockResolvedValue({
    logo: null,
    colors: ["#a33421", "#23453c", "#f4efe6"],
    fonts: ["Inter", "Fraunces"],
    summary: "A ceramics studio making tableware from reclaimed clay.",
    tone: "Direct, warm and plain-spoken.",
    audience: ["Home cooks", "Restaurants"],
    approvedLines: ["Made from reclaimed clay.", "Fired in Prague."],
    version: new Date("2026-11-09T12:00:00.000Z"),
  }),
  getStudioWebsiteCopy: vi.fn(),
  saveStudioBrandCopy: vi.fn(),
  saveStudioBrandLook: vi.fn(),
  saveStudioLogoPosition: vi.fn(),
  saveStudioWebsiteLogo: vi.fn(),
  uploadStudioProjectLogo: vi.fn(),
}));
vi.mock("@/lib/actions/design-md/action", () => ({
  startDesignMdGeneration: vi.fn(),
  pollDesignMdGeneration: vi.fn(),
  finalizeDesignMdGeneration: vi.fn(),
}));

const LABELS = english.App.Studio.BrandKit;

// Keep rem-based tap targets at the original Chromium scale in WebKit.
beforeEach(() => {
  const { style } = document.documentElement;
  const previous = style.fontSize;
  style.fontSize = "16px";
  return () => {
    style.fontSize = previous;
  };
});

async function showDialog(width: number, height: number) {
  await page.viewport(width, height);
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <StudioBrandKitDialog
        onLogoChange={() => {}}
        projectId="p"
        websiteUrl="https://example.com"
      />
    </NextIntlClientProvider>,
  );
  await page.getByRole("button", { name: english.App.Studio.brandKit }).click();
  await waitFor(() =>
    expect(
      screen.getByLabelText(LABELS.approvedLines).closest("fieldset")?.disabled,
    ).toBe(false),
  );
  const dialog = screen.getByRole("dialog");
  await Promise.all(
    dialog.getAnimations().map((animation) => animation.finished),
  );
  return dialog;
}

function expectOnScreen(name: string) {
  const button = screen.getByRole("button", { name });
  const box = button.getBoundingClientRect();
  expect(box.height).toBeGreaterThan(0);
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
  // Save stays disabled until the kit is edited.
  if (!button.matches(":disabled")) {
    expect(
      document
        .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        ?.closest("button"),
    ).toBe(button);
  }
}

describe("Content Studio brand kit dialog", () => {
  it.each([
    [390, 844],
    [1440, 900],
  ])(
    "keeps Close and Save on screen while the kit scrolls at %ipx",
    async (width, height) => {
      const dialog = await showDialog(width, height);
      expect(dialog.scrollHeight).toBeLessThanOrEqual(dialog.clientHeight);
      if (width < 640) {
        let scroller = dialog.querySelector("fieldset")?.parentElement;
        while (
          scroller &&
          !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        if (!scroller) throw new Error("Missing kit scroller");
        expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
      }
      expectOnScreen(LABELS.close);
      expectOnScreen(LABELS.save);
    },
  );

  it.each([
    [390, 844],
    [1440, 900],
  ])(
    "puts the logo controls on the logo tile, named and tappable, at %ipx",
    async (width, height) => {
      await showDialog(width, height);
      for (const name of [LABELS.uploadLogo, LABELS.findWebsiteLogo]) {
        const button = screen.getByRole("button", { name });
        const tile = button.closest('[role="group"]');
        if (!tile) throw new Error("Missing logo tile");
        const control = button.getBoundingClientRect();
        const box = tile.getBoundingClientRect();
        expect(control.left).toBeGreaterThanOrEqual(box.left);
        expect(control.right).toBeLessThanOrEqual(box.right);
        expect(control.top).toBeGreaterThanOrEqual(box.top);
        expect(control.bottom).toBeLessThanOrEqual(box.bottom);
        expect(Math.min(control.width, control.height)).toBeGreaterThanOrEqual(
          width < 768 ? 40 : 32,
        );
      }
    },
  );
});
