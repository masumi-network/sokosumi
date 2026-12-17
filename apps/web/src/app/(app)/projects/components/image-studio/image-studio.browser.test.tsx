import { render, screen } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { setLayoutTextScale } from "@/test/layout-text-scale";
import german from "../../../../../../messages/de.json";
import english from "../../../../../../messages/en.json";
import spanish from "../../../../../../messages/es.json";
import { FailedJob } from "./image-studio";
import { STUDIO_COMPOSER_GUTTER_CLASS } from "./studio-classes";
import { TEST_CATALOG } from "./studio-fixtures";
import { buildStudioLabels } from "./studio-labels";
import type { StudioJob } from "./types";

vi.mock("@/lib/actions/design-md/action", () => ({}));
vi.mock("@/lib/actions/image-studio/brand-kit", () => ({}));
vi.mock("@/lib/actions/image-studio/product-catalog", () => ({}));
vi.mock("@/lib/auth/auth.client", () => ({ authClient: {} }));
vi.mock("./studio-headline-kit", () => ({
  readStudioHeadlineKit: vi.fn(),
}));

vi.mock("@/lib/actions/image-studio/action", () => ({}));
vi.mock("@/lib/actions/image-studio/feedback", () => ({}));
const MESSAGES = { en: english, de: german, es: spanish } as const;
/** As long a name as the catalog carries, so the line wraps where it will. */
const catalog = {
  ...TEST_CATALOG,
  models: [
    { ...TEST_CATALOG.models[0], label: "Gemini 3.1 Flash Image" },
    ...TEST_CATALOG.models.slice(1),
  ],
};
const job = {
  id: "failed",
  status: "FAILED",
  kind: "GENERATE",
  model: catalog.models[0].generateEndpoint,
  error: "Unexpected status code: 422",
  failureReason: "provider_error",
  retryMayDuplicateCharge: false,
} as unknown as StudioJob;

async function showFailure(
  width: number,
  locale: keyof typeof MESSAGES,
  overrides: Partial<StudioJob> = {},
) {
  const translate = createTranslator({
    locale,
    messages: MESSAGES[locale].App.Studio,
  });
  const labels = buildStudioLabels((key) =>
    translate(key as Parameters<typeof translate>[0]),
  );
  await page.viewport(width, 400);
  setLayoutTextScale();
  render(
    <div lang={locale} className="flex">
      <aside className="hidden w-56 shrink-0 md:block" />
      <main className={`min-w-0 flex-1 py-4 ${STUDIO_COMPOSER_GUTTER_CLASS}`}>
        <FailedJob
          catalog={catalog}
          job={{ ...job, ...overrides }}
          labels={labels}
          onDismiss={() => {}}
          onRefresh={() => {}}
          onRetry={() => {}}
        />
      </main>
    </div>,
  );
  return labels;
}

function box(selector: string) {
  const found = document.querySelector(selector);
  if (!found?.getClientRects().length)
    throw new Error(`${selector} is not laid out`);
  return found.getBoundingClientRect();
}

describe("Content Studio failure notice", () => {
  it.each([
    [320, "en"],
    [320, "de"],
    [320, "es"],
    [390, "en"],
    [390, "de"],
    [390, "es"],
    [1024, "en"],
    [1024, "de"],
    [1024, "es"],
    [1440, "en"],
    [1440, "de"],
    [1440, "es"],
  ] as const)(
    "keeps the failure to one line beside Try again and dismiss at %ipx (%s)",
    async (width, locale) => {
      const labels = await showFailure(width, locale);
      const notice = box('[role="status"]');
      const summary = box("summary");
      const [text, status] = document.querySelectorAll("summary span");

      const retry = screen
        .getByRole("button", { name: labels.tryAgain })
        .getBoundingClientRect()
        .toJSON();
      const dismiss = box(`button[aria-label="${labels.close}"]`);

      // The line is never covered by either button, and dismiss stays on the
      // line's row at the far edge.
      const overlaps = (a: typeof notice, b: typeof notice) =>
        a.x < b.x + b.width &&
        b.x < a.x + a.width &&
        a.y < b.y + b.height &&
        b.y < a.y + a.height;
      expect(overlaps(summary, retry)).toBe(false);
      expect(overlaps(summary, dismiss)).toBe(false);
      expect(overlaps(retry, dismiss)).toBe(false);
      expect(dismiss.y + dismiss.height / 2).toBe(
        summary.y + summary.height / 2,
      );

      const sameRow = Math.abs(retry.y - summary.y) <= 1;
      const lines = Math.round((summary.height - 12) / 20);
      // Try again beside the line: one row, no button row underneath.
      // Previously:
      // A longer translation drops Try again directly under the line
      // rather than squeezing the line into a narrow column.
      // Now every locale keeps the controls beside the truncated text.
      expect(sameRow).toBe(true);
      // Wide, a single line of text; narrow, at most two. Now always one.
      expect(lines).toBe(1);
      // Production showed ~165px at 390 for title, sentence, toggle, button.
      expect(notice.height).toBe(56);
      expect(document.querySelector("summary")!.getAttribute("title")).toBe(
        `${catalog.models[0].label} ${labels.failedAfterModel} · ${labels.failedNoCharge}`,
      );
      expect(document.querySelector("summary")!.textContent).toBe(
        `${catalog.models[0].label} ${labels.failedAfterModel} · ${labels.failedNoCharge}`,
      );
      expect(status.textContent).toBe(
        ` ${labels.failedAfterModel} · ${labels.failedNoCharge}`,
      );
      const statusFits = status.scrollWidth <= status.clientWidth;
      expect(statusFits).toBe(
        width > 390 || (width === 390 && locale !== "de"),
      );
      if (!statusFits) {
        expect(box("summary span").width).toBeLessThanOrEqual(1);
      }
      const statusBounds = box("summary span:nth-of-type(2)");
      expect(statusBounds.x).toBeGreaterThanOrEqual(summary.x);
      expect(statusBounds.x + statusBounds.width).toBeLessThanOrEqual(
        summary.x + summary.width,
      );
      const chevron = box("summary svg:last-child");
      expect(chevron.x).toBeGreaterThanOrEqual(
        statusBounds.x + statusBounds.width,
      );
      expect(chevron.x + chevron.width).toBeLessThanOrEqual(
        summary.x + summary.width,
      );
      expect(chevron.width).toBe(16);
      expect(statusBounds.y).toBe(summary.y + 6);
      expect(statusBounds.height).toBe(20);
      expect(chevron.y + chevron.height / 2).toBe(
        summary.y + summary.height / 2,
      );
      expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
      if (width <= 390) {
        expect(text.scrollWidth > text.clientWidth).toBe(true);
      }

      // The reason and the provider's words wait behind the line.
      expect(
        screen.getByText(labels.failedBody.provider_error),
      ).not.toBeVisible();
      expect(screen.getByText(job.error ?? "")).not.toBeVisible();
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  it.each([390, 1440])(
    "opens to full-width details without moving Try again at %ipx",
    async (width) => {
      const labels = await showFailure(width, "en");
      const notice = box('[role="status"]');
      const before = screen
        .getByRole("button", { name: labels.tryAgain })
        .getBoundingClientRect()
        .toJSON();
      const dismissBefore = box(`button[aria-label="${labels.close}"]`);
      await userEvent.click(screen.getByText(catalog.models[0].label));

      expect(screen.getByText(labels.failedBody.provider_error)).toBeVisible();
      expect(screen.getByText(job.error ?? "")).toBeVisible();
      expect(
        screen
          .getByRole("button", { name: labels.tryAgain })
          .getBoundingClientRect()
          .toJSON(),
      ).toEqual(before);
      expect(box(`button[aria-label="${labels.close}"]`).toJSON()).toEqual(
        dismissBefore.toJSON(),
      );
      for (const paragraph of document.querySelectorAll("details p")) {
        const bounds = paragraph.getBoundingClientRect();
        expect(bounds.x).toBe(notice.x + 12);
        expect(bounds.width).toBe(notice.width - 24);
        expect(bounds.y).toBeGreaterThanOrEqual(before.y + before.height);
      }
    },
  );

  it.each(["provider_error", null] as const)(
    "shows the reason once when provider text repeats it (%s)",
    async (failureReason) => {
      const reason =
        failureReason === null
          ? english.App.Studio.failedBodyUnreported
          : english.App.Studio.FailureReasons[failureReason];
      await showFailure(390, "en", {
        failureReason,
        error: `  ${reason.toUpperCase().replaceAll(" ", "  \n")} !  `,
      });
      await userEvent.click(screen.getByText(catalog.models[0].label));

      expect(
        Array.from(
          document.querySelectorAll("details p"),
          (p) => p.textContent,
        ),
      ).toEqual([reason]);
    },
  );
});
