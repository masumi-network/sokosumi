import type { StudioProductPhoto } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { setLayoutTextScale } from "@/test/layout-text-scale";
import german from "../../../../../../messages/de.json";
import english from "../../../../../../messages/en.json";
import { StudioComposer } from "./studio-composer";
import { TEST_CATALOG } from "./studio-fixtures";
import { buildStudioLabels } from "./studio-labels";
import {
  StudioModeSwitch,
  StudioVideoComposer,
  videoSettingsFor,
} from "./studio-video-composer";

vi.mock("@/lib/auth/auth.client", () => ({ authClient: {} }));
vi.mock("./studio-headline-kit", () => ({
  readStudioHeadlineKit: vi.fn(),
}));

interface ComposerScenario {
  photo?: StudioProductPhoto | null;
  prompt?: string;
  undo?: boolean;
  locale?: "en" | "de";
  mode?: "image" | "video";
}

async function showComposer(
  width: number,
  {
    photo = null,
    prompt = "",
    undo = false,
    locale = "en",
    mode = "image",
  }: ComposerScenario = {},
) {
  const messages = locale === "de" ? german : english;
  const labels = studioLabels(locale);
  await page.viewport(width, 800);
  setLayoutTextScale();
  const modeSwitch = (
    <StudioModeSwitch labels={labels} mode={mode} onModeChange={() => {}} />
  );
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <div lang={locale} className="flex">
        <aside className="hidden w-64 shrink-0 md:block" />
        <main className="min-w-0 flex-1 p-4">
          <div className="mx-auto w-full max-w-3xl">
            {mode === "video" ? (
              <StudioVideoComposer
                busy={false}
                canGenerate
                model={TEST_CATALOG.videoModels[0]!}
                settings={videoSettingsFor(TEST_CATALOG.videoModels[0]!)}
                labels={labels}
                modeSwitch={modeSwitch}
                onClearSource={() => {}}
                onSettingsChange={() => {}}
                onGenerate={() => {}}
                onPromptChange={() => {}}
                prompt={prompt}
                promptRef={createRef()}
                source={null}
              />
            ) : (
              <StudioComposer
                busy={false}
                catalog={TEST_CATALOG}
                labels={labels}
                modeSwitch={modeSwitch}
                onApplyTemplate={() => {}}
                onClearReferences={() => {}}
                onGenerate={() => {}}
                onPhotoUploadChange={() => {}}
                onProductPhotoChange={() => {}}
                onPromptChange={() => {}}
                onTargetChange={() => {}}
                onUndoTemplate={undo ? () => {} : undefined}
                productPhoto={photo}
                prompt={prompt}
                referenceAssets={[]}
                target={{
                  settings: {
                    aspectRatio: "1:1",
                    resolution: "0.5K",
                    outputFormat: "png",
                    seed: null,
                  },
                }}
              />
            )}
          </div>
        </main>
      </div>
    </NextIntlClientProvider>,
  );
}

function studioLabels(locale: "en" | "de") {
  const messages = locale === "de" ? german : english;
  const translate = createTranslator({ locale, messages: messages.App.Studio });
  return buildStudioLabels((key) =>
    translate(key as Parameters<typeof translate>[0]),
  );
}

function expectToolbarFits(summaryName = /^1 image\b/) {
  const form = document.querySelector("form")!;
  const overflowing = [form, ...form.querySelectorAll("*")]
    .filter((child) => {
      const { overflowX } = getComputedStyle(child);
      return (
        ["auto", "scroll"].includes(overflowX) &&
        child.scrollWidth > child.clientWidth
      );
    })
    .map((child) => ({
      text: child.textContent,
      width: child.clientWidth,
      scrollWidth: child.scrollWidth,
    }));
  expect.soft(overflowing).toEqual([]);

  const controls = form.querySelectorAll<HTMLButtonElement>(
    'button, [role="radio"]',
  );
  const boxes = [];
  for (const control of controls) {
    const box = control.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    boxes.push(box);
    if (!control.matches(":disabled, [aria-disabled=true]")) {
      expect(
        document
          .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          ?.closest("button"),
      ).toBe(control);
    }
  }
  for (const [index, box] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      const overlapWidth =
        Math.min(box.x + box.width, other.x + other.width) -
        Math.max(box.x, other.x);
      const overlapHeight =
        Math.min(box.y + box.height, other.y + other.height) -
        Math.max(box.y, other.y);
      expect(overlapWidth > 0.5 && overlapHeight > 0.5).toBe(false);
    }
  }

  const summary = screen.getByRole("button", { name: summaryName });
  for (const span of summary.querySelectorAll("span:not(.sr-only)")) {
    expect(span.scrollWidth).toBeLessThanOrEqual(span.clientWidth);
  }
  expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
}

describe("Content Studio composer toolbar", () => {
  it.each([320, 390, 1024, 1280, 1440])(
    "keeps both add actions and every summary clear of overlap and horizontal scroll at %ipx",
    async (width) => {
      await showComposer(width);
      expect(
        screen.queryAllByRole("button", { name: "Add product photo" }).length,
      ).toBe(1);
      expect(
        screen.queryAllByRole("button", {
          name: english.App.Studio.templates,
        }).length,
      ).toBe(1);
      expect(screen.queryAllByRole("radio", { name: "Image" }).length).toBe(1);
      expect(screen.queryAllByRole("radio", { name: "Video" }).length).toBe(1);
      expect(screen.queryAllByRole("button", { name: "Advanced" }).length).toBe(
        0,
      );
      expect(screen.queryAllByRole("button", { name: /^Options/ }).length).toBe(
        1,
      );
      expectToolbarFits();
    },
  );

  it("keeps a selected product photo and its removal control inside the narrow composer", async () => {
    await showComposer(390, {
      photo: {
        id: "photo-1",
        name: "a-very-long-product-photo-filename-for-the-ad-composer.png",
      },
    });
    expect(
      screen.queryAllByRole("button", { name: "Remove product photo" }).length,
    ).toBe(1);
    expectToolbarFits();
  });

  it("keeps undo, character count and the plan visible beside a nearly full narrow prompt", async () => {
    await showComposer(390, { prompt: "x".repeat(3600), undo: true });
    expect(
      screen.queryAllByRole("button", {
        name: english.App.Studio.undoTemplate,
      }).length,
    ).toBe(1);
    expect(screen.queryAllByText(/3,600 \/ 4,000/).length).toBe(1);
    expectToolbarFits();
  });

  it("fits longer German labels on the narrow composer", async () => {
    await showComposer(390, { locale: "de" });
    expect(
      screen.queryAllByRole("button", {
        name: german.App.Studio.addProductPhoto,
      }).length,
    ).toBe(1);
    expect(
      screen.queryAllByRole("button", { name: german.App.Studio.templates })
        .length,
    ).toBe(1);
    expectToolbarFits(/^1 Bild\b/);
  });

  it.each([
    ["image", 390],
    ["video", 390],
    ["image", 1440],
    ["video", 1440],
  ] as const)(
    "gives the %s composer's Image and Video pills a 44px tap target only on phones (%ipx)",
    async (mode, width) => {
      await showComposer(width, { mode });
      // On a phone the target reaches 8px past the 28px pill (44px); from md
      // up it is the pill itself.
      const extension = width < 768 ? 8 : 0;
      for (const name of ["Image", "Video"]) {
        const radio = screen.getByRole("radio", { name });
        const rect = radio.getBoundingClientRect();
        expect(rect.height).toBe(28);
        const x = rect.x + rect.width / 2;
        const top = rect.top - extension;
        const bottom = rect.bottom + extension;
        // Probe the first and last target pixels and their neighbors.
        const hits = [top - 1, top, bottom - 1, bottom].map(
          (y) =>
            document.elementFromPoint(x, y)?.closest("[role=radio]") === radio,
        );
        expect(hits).toEqual([false, true, true, false]);
      }
      // The video toolbar is one row that scrolls sideways by design, so only
      // the image toolbar must fit without overlap.
      if (mode === "image") expectToolbarFits();
    },
  );
});

describe("Content Studio video composer toolbar", () => {
  it.each([320, 390, 1024, 1440])(
    "shows the mode switch and options without horizontal scroll at %ipx",
    async (width) => {
      await showComposer(width, { mode: "video" });
      expect(screen.queryAllByRole("radio", { name: "Video" }).length).toBe(1);
      expect(screen.queryAllByRole("button", { name: "Advanced" }).length).toBe(
        0,
      );
      expectToolbarFits(/^Options/);
    },
  );

  it("fits longer German labels on the narrow composer", async () => {
    await showComposer(390, { mode: "video", locale: "de" });
    expectToolbarFits(new RegExp(`^${german.App.Studio.moreOptions}`));
  });
});
