import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoBarNumber, SeoPriority, SeoSeverity } from "./seo-shared";

afterEach(cleanup);

it("uses English for an audit row's impact and search count in a German workspace", async () => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoSeverity severity="major" />
        <SeoBarNumber value={1234} max={2000} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  const severity = screen.getByText(english.App.Seo.severity.major);
  expect(severity).toHaveAttribute("lang", "en");
  await user.hover(severity);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent(english.App.Seo.severityHint.major);
  expect(tooltip.closest("[data-slot=tooltip-content]")).toHaveAttribute(
    "lang",
    "en",
  );
  // The count carries no unit: its column head, or on a phone the label of its cell, names it.
  expect(screen.getByText("1,234")).toHaveAttribute("lang", "en");
});

it("names the severity of an issue in English and the plan's rating in the reader's language", async () => {
  const user = userEvent.setup();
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
  const priority = screen.getByText(
    `${german.App.Seo.planMessage.priorityName}: Hoch`,
  );
  expect(priority).toHaveAttribute("lang", "de");
  await user.hover(priority);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent(
    german.App.Seo.planMessage.priorityHint.high,
  );
  expect(tooltip.closest("[data-slot=tooltip-content]")).toHaveAttribute(
    "lang",
    "de",
  );
});
