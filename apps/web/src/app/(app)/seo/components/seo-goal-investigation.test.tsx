import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoGoalInvestigation } from "./seo-goal-investigation";

type Control = Parameters<typeof SeoGoalInvestigation>[0]["control"];
const channel = (rate: number, sessions: number) => ({ rate, sessions });
const direct = [channel(0.3, 300), channel(0.25, 400)] as const;
const control = (
  assessment: Control["assessment"],
  organic: [ReturnType<typeof channel>, ReturnType<typeof channel>],
) =>
  ({
    pageUrl: "https://example.com/pricing",
    event: "sign_up",
    timeZone: "Europe/Oslo",
    assessment,
    before: {
      from: "2026-05-26",
      to: "2026-06-01",
      organic: organic[0],
      direct: direct[0],
    },
    after: {
      from: "2026-06-02",
      to: "2026-06-08",
      organic: organic[1],
      direct: direct[1],
    },
  }) satisfies Control;

it.each([
  {
    name: "a held rate, with a count derived by Core's rounding (99 x 0.17 = 16.83)",
    control: control("goal_held", [channel(0.2, 100), channel(0.17, 99)]),
    headline:
      "The audit did not flag a drop of 20% or more in the organic goal rate.",
    recommendation: /other key events changed/,
    evidence: [
      "20%",
      "17%",
      "about 20 of 100 sessions",
      "about 17 of 99 sessions",
    ],
  },
  {
    name: "a small rate that a whole percent would show as 0% (5 to 4 of 20,000)",
    control: control("organic_declined", [
      channel(5 / 20000, 20000),
      channel(4 / 20000, 20000),
    ]),
    headline:
      "The audit flagged only the organic goal rate as down 20% or more.",
    recommendation: /device and query mix/,
    evidence: [
      "0.025%",
      "0.02%",
      "about 5 of 20,000 sessions",
      "about 4 of 20,000 sessions",
    ],
  },
  {
    name: "more sessions with an unchanged count (5 of 1,000 to 5 of 1,111)",
    control: control("handoff", [
      channel(5 / 1000, 1000),
      channel(5 / 1111, 1111),
    ]),
    headline: "Organic sessions rose. Sessions with this event did not.",
    recommendation: /where visitors leave/,
    evidence: [
      "0.5%",
      "0.45%",
      "about 5 of 1,000 sessions",
      "about 5 of 1,111 sessions",
    ],
  },
])("shows $name in English under a German UI", (c) => {
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoGoalInvestigation control={c.control} />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  const table = screen.getByRole("table", { name: "Sessions with sign_up" });
  expect(screen.getByText(c.headline)).toBeVisible();
  expect(screen.getByText(c.recommendation)).toBeVisible();
  for (const text of [
    "Earlier period",
    "Selected period",
    "30%",
    "25%",
    "about 90 of 300 sessions",
    "about 100 of 400 sessions",
    ...c.evidence,
  ])
    expect(within(table).getByText(text)).toBeVisible();
  expect(screen.getByText(/rate times the sessions, rounded/)).toBeVisible();
});
