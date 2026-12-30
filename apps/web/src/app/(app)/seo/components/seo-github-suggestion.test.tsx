import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import type { SeoGithubOffer } from "../seo-github-data";
import { SeoAuditIndex } from "./seo-audit-index";
import { SeoGithubSuggestion } from "./seo-github-suggestion";

vi.mock("@/lib/project-scope-list.client", () => ({
  fetchScopeList: async () => ({ projects: [], nextCursor: null }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/actions/seo/set-audit-archived", () => ({
  setSeoAuditArchivedAction: vi.fn(),
}));
vi.mock("@/lib/actions/seo/create-audit", () => ({
  createSeoAuditAction: vi.fn(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "member" } },
  }),
}));
vi.mock("./seo-workspace-entry", () => ({ loadSeoWorkspace: vi.fn() }));

const copy = messages.App.Seo.github;

async function show(value: SeoGithubOffer) {
  const offer = Promise.resolve(value);
  return act(async () =>
    render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={new QueryClient()}>
          <NextIntlClientProvider
            locale="en"
            timeZone="UTC"
            messages={messages}
            formats={createFormats()}
          >
            <SeoAuditIndex
              audits={[]}
              nextCursor={null}
              projectId={null}
              githubSuggestion={<SeoGithubSuggestion offer={offer} />}
            />
          </NextIntlClientProvider>
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    ),
  );
}

const suggestion = () => screen.queryByRole("region", { name: copy.title });

async function expectMenuLink() {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: messages.App.Seo.audits.listOptions }),
  );
  expect(screen.getByRole("menuitem", { name: copy.manage })).toHaveAttribute(
    "href",
    "/connections?provider=github",
  );
}

describe("SEO GitHub suggestion", () => {
  beforeEach(() => localStorage.clear());

  it("links to the GitHub connection while it is offered", async () => {
    await show({ viewer: "member:org" });
    expect(screen.getByRole("link", { name: copy.connect })).toHaveAttribute(
      "href",
      "/connections?provider=github",
    );
  });

  it("is absent once connected and keeps the menu link", async () => {
    await show(null);
    expect(suggestion()).toBeNull();
    await expectMenuLink();
  });

  it("stays dismissed after a reload and leaves the way back in the menu", async () => {
    await show({ viewer: "member:org" });
    await userEvent.click(screen.getByRole("button", { name: copy.dismiss }));
    expect(suggestion()).toBeNull();
    expect(
      screen.getByRole("button", { name: messages.App.Seo.audits.listOptions }),
    ).toHaveFocus();
    cleanup();
    await show({ viewer: "member:org" });
    expect(suggestion()).toBeNull();
    await expectMenuLink();
  });

  it("moves focus to the menu of its own page, not of one kept hidden", async () => {
    const hidden = document.body.appendChild(document.createElement("button"));
    hidden.setAttribute("data-seo-menu", "");
    document.body.prepend(hidden);
    await show({ viewer: "member:org" });
    await userEvent.click(screen.getByRole("button", { name: copy.dismiss }));
    expect(
      screen.getByRole("button", { name: messages.App.Seo.audits.listOptions }),
    ).toHaveFocus();
    hidden.remove();
  });

  it.each(["member:other-org", "other-member:org"])(
    "keeps a dismissal away from %s",
    async (viewer) => {
      await show({ viewer: "member:org" });
      await userEvent.click(screen.getByRole("button", { name: copy.dismiss }));
      cleanup();
      await show({ viewer });
      expect(suggestion()).toBeVisible();
    },
  );
});
