import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import german from "../../../../../../messages/de.json";
import english from "../../../../../../messages/en.json";
import { StudioProjectToolbar } from "./studio-project-toolbar";
import { StudioWebsiteTools } from "./studio-website-tools";

vi.mock("@/lib/auth/auth.client", () => ({ authClient: {} }));
vi.mock("@/lib/actions/design-md/action", () => ({}));
vi.mock("@/lib/actions/image-studio/brand-kit", () => ({}));
vi.mock("@/lib/actions/image-studio/product-catalog", () => ({}));

async function showToolbar(width: number, locale: "en" | "de" = "en") {
  const messages = locale === "de" ? german : english;
  await page.viewport(width, 600);
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <StudioProjectToolbar assistantOpen={false} onAssistantToggle={() => {}}>
        <StudioWebsiteTools
          canUseProduct
          onLogoChange={() => {}}
          onUseBatch={() => {}}
          onUseProduct={() => {}}
          projectId="project-1"
          websiteUrl="https://example.com"
        />
      </StudioProjectToolbar>
    </NextIntlClientProvider>,
  );
  const studio = messages.App.Studio;
  return [
    studio.WebsiteDraft.prepare,
    studio.brandKit,
    studio.ProductCatalog.title,
    studio.Assistant.title,
  ].map((name) => {
    const button = screen.getByRole("button", { name });
    const box = button.getBoundingClientRect();
    expect(box.height, name).toBeGreaterThan(0);
    return { button, box, name };
  });
}

describe("Content Studio project toolbar", () => {
  it.each([
    [320, "en"],
    [390, "en"],
    [390, "de"],
    [767, "de"],
    [1279, "de"],
  ] as const)(
    "keeps every action named and on one row at %ipx (%s)",
    async (width, locale) => {
      const buttons = await showToolbar(width, locale);
      for (const { box } of buttons) {
        expect(box.y).toBe(buttons[0].box.y);
        // Icon only: the label is hidden, so the button is about square.
        expect(box.width).toBeLessThanOrEqual(box.height + 8);
      }
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  it.each([1280, 1440])(
    "shows every label on one row at %ipx",
    async (width) => {
      const buttons = await showToolbar(width);
      for (const { box, button, name } of buttons) {
        expect(box.y).toBe(buttons[0].box.y);
        expect(box.width).toBeGreaterThan(box.height * 2);
        expect(button.innerText).toBe(name);
      }
    },
  );
});
