import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import english from "../../../../../messages/en.json";
import {
  type SeoStatisticsForm,
  SeoStatisticsSource,
} from "./seo-statistics-source";

// The component reads a few fields of the query result; the rest of the form is not its subject.
function show(overrides: Record<string, unknown>) {
  const form = {
    provider: "search_console",
    connected: true,
    channel: "organic",
    propertiesUnavailable: false,
    sitesWithoutProperty: [],
    eligibleProperties: [],
    propertyId: "",
    selectedPropertyId: undefined,
    setPropertyId: () => {},
    ...overrides,
  } as unknown as SeoStatisticsForm;
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={english}>
      <SeoStatisticsSource form={form} focused={false} />
    </NextIntlClientProvider>,
  );
}

it("draws the property line as bones while the properties load, and says the wait for a screen reader", () => {
  show({ properties: { isPending: true, isFetching: true, data: undefined } });
  const wait = screen.getByRole("status");
  expect(wait).not.toHaveAttribute("aria-busy", "true");
  expect(wait).toHaveTextContent(english.App.Seo.statistics.propertiesLoading);
  expect(wait.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
  expect(screen.queryByRole("combobox")).toBeNull();
  // The section keeps its name: the bone is the property line of Search Console.
  expect(
    screen.getByRole("region", { name: "Search Console" }),
  ).toContainElement(wait);
});

it("keeps a failed properties read as its text and Try again, not a bone", () => {
  show({
    properties: {
      isPending: false,
      isFetching: false,
      isError: true,
      data: undefined,
    },
    propertiesUnavailable: true,
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    english.App.Seo.statistics.propertiesFailed,
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
});
