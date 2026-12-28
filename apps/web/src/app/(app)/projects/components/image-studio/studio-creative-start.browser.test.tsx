import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { StudioProjectScopePrompt } from "@/app/studio/components/studio-project-scope-prompt";
import english from "../../../../../../messages/en.json";
import { StudioCreativeStart } from "./studio-creative-start";

vi.mock("@/lib/auth/auth.client", () => ({ authClient: {} }));
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScopeSwitch: () => ({ select: vi.fn() }),
}));
// A workspace with projects: the empty state offers Select project and Start
// from a website beside Choose what to make, the row production showed uneven.
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useHasAnyScopeProject: () => ({ isPending: false, hasProjects: true }),
}));

const studio = english.App.Studio;

/** The empty state's action row as `image-studio.tsx` lays it out. */
async function showEmptyState(width: number) {
  await page.viewport(width, 600);
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <div className="space-y-2 px-4 pt-8 text-center">
        <h2 className="text-foreground text-3xl font-semibold text-balance">
          {studio.emptyTitle}
        </h2>
        <p className="text-muted-foreground text-sm text-pretty">
          {studio.emptyBody}
        </p>
        <div
          className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-2"
          data-testid="studio-empty-actions"
        >
          <StudioProjectScopePrompt
            body={studio.pickBody}
            createActionLabel={studio.startFromWebsite}
          />
          <StudioCreativeStart
            onApplyBrief={() => {}}
            onFocusPrompt={() => {}}
          />
        </div>
      </div>
    </NextIntlClientProvider>,
  );
}

describe("Content Studio empty state actions", () => {
  it.each([390, 1024, 1440])(
    "gives all three buttons one height at %ipx",
    async (width) => {
      await showEmptyState(width);
      const names = [
        english.App.ProjectScope.selectProject,
        studio.startFromWebsite,
        studio.CreativeStart.open,
      ];
      const heights = names.map((name) => {
        const button = screen.getByRole("button", { name });
        const { height } = button.getBoundingClientRect();
        expect(height, name).toBeGreaterThan(0);
        return height;
      });
      expect(new Set(heights).size, `heights ${heights.join(", ")}`).toBe(1);
    },
  );
});
