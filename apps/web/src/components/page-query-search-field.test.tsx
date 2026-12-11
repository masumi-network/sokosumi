import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { describe, expect, it, vi } from "vitest";

import messages from "../../messages/en.json";
import { PageQuerySearchField } from "./page-query-search-field";

function renderField(loading?: boolean) {
  const onUrlUpdate = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <NuqsTestingAdapter onUrlUpdate={onUrlUpdate}>
        <PageQuerySearchField placeholder="Search tasks" loading={loading} />
      </NuqsTestingAdapter>
    </NextIntlClientProvider>,
  );
  return onUrlUpdate;
}

describe("PageQuerySearchField", () => {
  it("spins from the first keystroke until the debounced URL update lands", async () => {
    const onUrlUpdate = renderField();
    const field = screen.getByRole("searchbox", { name: "Search tasks" });
    expect(screen.queryByTestId("search-field-loading")).toBeNull();

    await userEvent.type(field, "ab");

    expect(screen.getByTestId("search-field-loading")).toBeTruthy();
    expect(field.getAttribute("aria-busy")).toBe("true");
    expect(onUrlUpdate).not.toHaveBeenCalled();

    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId("search-field-loading")).toBeNull(),
    );
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toBe("?q=ab");
    expect(field.getAttribute("aria-busy")).toBeNull();
  });

  it("keeps spinning while the caller's transition is pending", () => {
    renderField(true);

    expect(screen.getByTestId("search-field-loading")).toBeTruthy();
  });
});
