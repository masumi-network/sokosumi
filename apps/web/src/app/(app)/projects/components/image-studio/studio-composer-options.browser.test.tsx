import { render, screen, within } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import german from "../../../../../../messages/de.json";
import english from "../../../../../../messages/en.json";
import { StudioComposer } from "./studio-composer";
import { TEST_CATALOG } from "./studio-fixtures";
import { buildStudioLabels } from "./studio-labels";

vi.mock("@/lib/auth/auth.client", () => ({ authClient: {} }));
vi.mock("./studio-headline-kit", () => ({
  readStudioHeadlineKit: vi.fn(),
}));

/**
 * The composer sits where production puts it, part-way down the page, and the
 * Options popover opens above its trigger with only the room left above it.
 */
async function showOptions(width: number, locale: "en" | "de" = "en") {
  const messages = locale === "de" ? german : english;
  const translate = createTranslator({ locale, messages: messages.App.Studio });
  const labels = buildStudioLabels((key) =>
    translate(key as Parameters<typeof translate>[0]),
  );
  const height = width < 768 ? 844 : 768;
  await page.viewport(width, height);
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <main lang={locale} className="p-4" style={{ paddingTop: height / 2 }}>
        <div className="mx-auto w-full max-w-3xl">
          <StudioComposer
            busy={false}
            catalog={TEST_CATALOG}
            labels={labels}
            onApplyTemplate={() => {}}
            onClearReferences={() => {}}
            onGenerate={() => {}}
            onPhotoUploadChange={() => {}}
            onPromptChange={() => {}}
            onTargetChange={() => {}}
            prompt=""
            referenceAssets={[]}
            target={{
              settings: {
                aspectRatio: "1:1",
                resolution: "1K",
                outputFormat: "png",
                seed: null,
              },
            }}
          />
        </div>
      </main>
    </NextIntlClientProvider>,
  );
  await page
    .getByRole("button", { name: labels.moreOptions, exact: false })
    .click();
  const content = await screen.findByRole("dialog");
  await Promise.all(
    content.getAnimations().map((animation) => animation.finished),
  );
  return content;
}

describe("Content Studio Options popover", () => {
  it.each([390, 1024])("keeps placements in view at %ipx", async (width) => {
    const options = await showOptions(width);
    const placements = within(options)
      .getByText(english.App.Studio.adPlacements)
      .getBoundingClientRect();
    expect(placements.height).toBeGreaterThan(0);
    expect(placements.bottom).toBeLessThanOrEqual(
      options.getBoundingClientRect().bottom,
    );
  });

  it.each(["en", "de"] as const)(
    "keeps each option label on one line at 390px in %s",
    async (locale) => {
      const options = await showOptions(390, locale);
      const studio = (locale === "de" ? german : english).App.Studio;
      for (const label of [studio.creativeDirection, studio.adPlacements]) {
        const element = within(options).getByText(label);
        const lines =
          element.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(element).lineHeight);
        expect(Math.round(lines)).toBe(1);
      }
      expect(options.scrollWidth).toBeLessThanOrEqual(options.clientWidth);
    },
  );
});
