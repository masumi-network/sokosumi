import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoBarNumber, SeoPriority, SeoSeverity } from "./seo-shared";

it("uses English for an audit row's impact and search count in a German workspace", () => {
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoSeverity severity="major" />
        <SeoBarNumber value={1234} max={2000} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByTitle(english.App.Seo.severityHint.major)).toHaveAttribute(
    "lang",
    "en",
  );
  // The count carries no unit: its column head, or on a phone the label of its cell, names it.
  expect(screen.getByText("1,234")).toHaveAttribute("lang", "en");
});

it("names the severity of an issue in English and the plan's rating in the reader's language", () => {
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoSeverity severity="major" labelled />
        <SeoPriority priority="high" labelled />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  // The severity is a result of the check; the rating is a label of the app over the plan.
  expect(screen.getByText("Issue severity: High")).toHaveAttribute(
    "lang",
    "en",
  );
  expect(
    screen.getByText(`${german.App.Seo.planMessage.priorityName}: Hoch`),
  ).toHaveAttribute("lang", "de");
  expect(
    screen.getByTitle(german.App.Seo.planMessage.priorityHint.high),
  ).toHaveAttribute("lang", "de");
});
