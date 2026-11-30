import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoGoalInvestigation } from "./seo-goal-investigation";

const control = {
  pageUrl: "https://example.com/pricing",
  event: "sign_up",
  timeZone: "Europe/Oslo",
  assessment: "goal_held",
  before: {
    from: "2026-05-26",
    to: "2026-06-01",
    organic: { rate: 0.2, sessions: 100 },
    direct: { rate: 0.1, sessions: 50 },
  },
  after: {
    from: "2026-06-02",
    to: "2026-06-08",
    organic: { rate: 0.17, sessions: 110 },
    direct: { rate: 0.05, sessions: 80 },
  },
} satisfies Parameters<typeof SeoGoalInvestigation>[0]["control"];

it("shows a held goal rate with its measured populations, in English under a German UI", () => {
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoGoalInvestigation control={control} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  const table = screen.getByRole("table", { name: "Sessions with sign_up" });
  expect(
    screen.getByText(
      "The organic goal rate stayed level, rose, or fell by less than 20%.",
    ),
  ).toBeVisible();
  expect(
    screen.getByText(/Check which other key events changed/),
  ).toBeVisible();
  for (const text of [
    "Earlier period",
    "Selected period",
    "20%",
    "17%",
    "10%",
    "5%",
    "of 100 sessions",
    "of 110 sessions",
    "of 50 sessions",
    "of 80 sessions",
  ])
    expect(within(table).getByText(text)).toBeVisible();
  expect(screen.getByText(/recorded sign_up/)).toBeVisible();
});
