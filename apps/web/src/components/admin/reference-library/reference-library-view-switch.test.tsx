import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";
import { describe, expect, it, vi } from "vitest";

import messages from "../../../../messages/en.json";
import { ReferenceLibraryViewSwitch } from "./reference-library-view-switch";

function renderSwitch(onUrlUpdate: (event: UrlUpdateEvent) => void) {
  return render(
    <NuqsTestingAdapter
      searchParams="?view=library&cursor=2.1.00000001-0000-4000-8000-000000000000"
      onUrlUpdate={onUrlUpdate}
      hasMemory
    >
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <ReferenceLibraryViewSwitch />
      </NextIntlClientProvider>
    </NuqsTestingAdapter>,
  );
}

describe("ReferenceLibraryViewSwitch", () => {
  it("switches to the review deck", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderSwitch(onUrlUpdate);

    await userEvent.click(screen.getByRole("radio", { name: "Review" }));

    await vi.waitFor(() =>
      expect(
        onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.has("cursor"),
      ).toBe(false),
    );
    // The default view drops out of the URL.
    expect(onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.has("view")).toBe(
      false,
    );
  });

  it("filters by priority from the first page", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    renderSwitch(onUrlUpdate);

    await userEvent.click(screen.getByRole("radio", { name: "Priority 2" }));

    await vi.waitFor(() => {
      const params = onUrlUpdate.mock.calls.at(-1)?.[0].searchParams;
      expect(params?.get("priority")).toBe("2");
      expect(params?.has("cursor")).toBe(false);
    });
  });
});
