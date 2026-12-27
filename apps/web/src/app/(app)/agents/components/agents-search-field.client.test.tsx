import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { Activity } from "react";
import { expect, it, vi } from "vitest";

import messages from "@/../messages/en.json";
import { SearchablePageContent } from "@/components/searchable-page-content";

import { AgentsSearchField } from "./agents-search-field.client";

vi.mock("@/app/chat/components/room-cache-provider", () => ({
  useChromePathname: () => "/agents",
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const onUrlUpdate = vi.fn();

function page(mode: "visible" | "hidden" = "visible") {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <NuqsTestingAdapter
        hasMemory
        searchParams="?query=seo"
        onUrlUpdate={onUrlUpdate}
      >
        <SearchablePageContent sidebar>
          <Activity mode={mode}>
            <AgentsSearchField placeholder="Search agents" />
          </Activity>
        </SearchablePageContent>
      </NuqsTestingAdapter>
    </NextIntlClientProvider>
  );
}

it("fills the search from the link, again on Back, and keeps the URL in step", async () => {
  const { rerender } = render(page());
  await waitFor(() => expect(screen.getByRole("searchbox")).toHaveValue("seo"));

  rerender(page("hidden"));
  rerender(page());
  await waitFor(() => expect(screen.getByRole("searchbox")).toHaveValue("seo"));

  await userEvent.type(screen.getByRole("searchbox"), "x");
  await waitFor(() =>
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe("?query=seox"),
  );
});
