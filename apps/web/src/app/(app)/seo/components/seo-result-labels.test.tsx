import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoBarNumber, SeoPriority, SeoSeverity } from "./seo-shared";

afterEach(cleanup);

it("formats the severity, its explanation and search count in the workspace language", async () => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoSeverity severity="major" />
        <SeoBarNumber value={1234} max={2000} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  const severity = screen.getByText(german.App.Seo.severity.major);
  expect(severity).toHaveAttribute("lang", "de");
  await user.hover(severity);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent(german.App.Seo.severityHint.major);
  expect(tooltip.closest("[data-slot=tooltip-content]")).toHaveAttribute(
    "lang",
    "de",
  );
  // The count carries no unit: its column head, or on a phone the label of its cell, names it.
  expect(screen.getByText("1.234")).toHaveAttribute("lang", "de");
});

it("names severity and plan priority in the same language", async () => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoSeverity severity="major" labelled />
        <SeoPriority priority="high" />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("Schwere des Problems: Hoch")).toHaveAttribute(
    "lang",
    "de",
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
