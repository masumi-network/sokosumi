import { render, screen } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";

import { setLayoutTextScale } from "@/test/layout-text-scale";
import english from "../../../../../../messages/en.json";
import { TEST_CATALOG } from "./studio-fixtures";
import { StudioGallery } from "./studio-gallery";
import { buildStudioLabels } from "./studio-labels";
import type { StudioAsset } from "./types";

export const ASSETS = Array.from(
  { length: 4 },
  (_unused, index): StudioAsset => ({
    id: `asset-${index}`,
    projectId: "project-1",
    rootId: `asset-${index}`,
    parentId: null,
    version: index + 1,
    prompt: "A square social ad",
    model: "vendor/model-a",
    width: 1024,
    height: 1024,
    bytes: 1000,
    contentType: "image/png",
    createdAt: new Date("2026-10-02T09:00:00Z"),
    projectName: "Studio",
    mediaType: "IMAGE",
    video: null,
    contentPath: "/test.png",
    myThumb: null,
    myReasons: [],
    myComment: null,
    thumbsUp: 0,
    thumbsDown: 0,
    score: 0,
    jobId: `job-${index}`,
    settings: { outputFormat: "png" },
  }),
);
export const ACTION_NAMES = [
  "Re-roll",
  "New variation",
  "Reuse prompt",
  "Download",
];

export function showGallery() {
  setLayoutTextScale();
  const translate = createTranslator({
    locale: "en",
    messages: english.App.Studio,
  });
  const labels = buildStudioLabels((key) =>
    translate(key as Parameters<typeof translate>[0]),
  );
  render(
    <NuqsTestingAdapter>
      <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
        <main className="p-3">
          <StudioGallery
            activeJobs={[]}
            assets={ASSETS}
            cancelRequestedJobIds={[]}
            catalog={TEST_CATALOG}
            labels={labels}
            onCancelJob={() => {}}
            onOpen={() => {}}
            onReroll={() => {}}
            onReusePrompt={() => {}}
            onToggleSelect={() => {}}
            onVariation={() => {}}
            queued={[]}
            selectedIds={[]}
          />
        </main>
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
}
export function visibleCount(name: string) {
  return [
    ...screen.queryAllByRole("button", { name }),
    ...screen.queryAllByRole("link", { name }),
  ].filter((el) => el.checkVisibility({ visibilityProperty: true })).length;
}
