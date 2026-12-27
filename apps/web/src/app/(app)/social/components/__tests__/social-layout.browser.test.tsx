import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, server, userEvent } from "vitest/browser";
import { SocialAllProjectsTabs } from "@/app/social/components/social-all-projects-tabs";
import { Button } from "@/components/ui/button";
import { setLayoutTextScale } from "@/test/layout-text-scale";

import german from "../../../../../../messages/de.json";
import english from "../../../../../../messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, refresh() {} }),
}));
vi.mock("@/app/social/components/social-accounts-project-prompt", () => ({
  SocialAccountsProjectPrompt: () => <p>Accounts panel</p>,
}));
vi.mock(
  "@/app/projects/components/social-posts/social-post-statistics",
  () => ({
    SocialPostStatistics: () => null,
  }),
);

describe("Social tabs layout", () => {
  it.each([
    { width: 320, locale: "en", messages: english },
    { width: 390, locale: "en", messages: english },
    { width: 390, locale: "de", messages: german },
    { width: 1280, locale: "en", messages: english },
  ])(
    "shows every tab and the new-post action at $width px ($locale)",
    async ({ width, locale, messages }) => {
      await page.viewport(width, 800);
      setLayoutTextScale();
      render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <NuqsTestingAdapter searchParams="?tab=accounts">
            <div className="p-4">
              <SocialAllProjectsTabs
                actions={
                  <Button className="h-11 shrink-0 md:h-10" size="sm">
                    +<span className="sr-only md:not-sr-only">New post</span>
                  </Button>
                }
                attention={<p>Needs attention</p>}
                calendar={<p>Calendar</p>}
                title="Social posts"
                workspaceId="workspace-1"
              />
            </div>
          </NuqsTestingAdapter>
        </NextIntlClientProvider>,
      );
      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(5);
      const firstTab = tabs[0].getBoundingClientRect();
      const action = screen
        .getByRole("button", { name: /New post/ })
        .getBoundingClientRect();
      expect(action.width).toBeGreaterThan(0);
      for (const tab of tabs) {
        const box = tab.getBoundingClientRect();
        expect(box.x).toBeGreaterThanOrEqual(0);
        // The tabs sit in the header's second row, under the action.
        expect(box.right).toBeLessThanOrEqual(width);
        expect(box.y).toBeGreaterThanOrEqual(action.bottom);
        expect(
          document
            .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            ?.closest('[role="tab"]'),
        ).toBe(tab);
        if (width >= 768) expect(box.y).toBeCloseTo(firstTab.y);
      }
      expect(screen.getByRole("tab", { selected: true }).textContent).toContain(
        messages.App.Projects.SocialPosts.sections.accounts,
      );
      const list = screen.getByRole("tablist");
      expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
      expect(action.right).toBeLessThanOrEqual(width);
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );
});
describe("App-wide preview overlay clearance", () => {
  it.each([390, 1280])(
    "scrolls and focuses the last control clear of the toolbar at %ipx",
    async (width) => {
      await page.viewport(width, 800);
      setLayoutTextScale();
      render(
        <main
          data-app-main=""
          className="flex h-dvh flex-col overflow-y-auto p-4"
        >
          <div
            data-app-main-inner=""
            className="flex min-h-full flex-1 flex-col"
          >
            <button type="button" className="mt-auto h-11 self-end">
              Last control
            </button>
          </div>
        </main>,
      );
      const main = screen.getByRole("main");
      expect(main.scrollHeight - main.clientHeight).toBe(0);
      const tools = document.createElement("vercel-live-feedback");
      document.body.append(tools);
      onTestFinished(() => tools.remove());
      render(
        <button
          type="button"
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            width: 44,
            height: 44,
          }}
          onClick={(event) => {
            event.currentTarget.dataset.activated = "true";
          }}
        >
          Preview tools
        </button>,
        { container: tools },
      );
      const last = screen.getByRole("button", { name: "Last control" });
      last.focus();
      main.scrollTop = main.scrollHeight;
      const control = last.getBoundingClientRect();
      const preview = screen.getByRole("button", { name: "Preview tools" });
      expect(control.bottom).toBeLessThanOrEqual(
        preview.getBoundingClientRect().y - 8,
      );
      expect(
        document.elementFromPoint(
          control.right - 4,
          control.y + control.height / 2,
        ),
      ).toBe(last);
      // WebKit needs Option+Tab to reach buttons with default keyboard settings.
      await userEvent.keyboard(
        server.browser === "chromium"
          ? "{Tab}{Enter}"
          : "{Alt>}{Tab}{/Alt}{Enter}",
      );
      expect(preview.dataset.activated).toBe("true");
    },
  );
});
