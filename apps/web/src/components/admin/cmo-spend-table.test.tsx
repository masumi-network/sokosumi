import type { AdminCmoSpend } from "@sokosumi/core-client";
import { render, screen, within } from "@testing-library/react";
import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";

import { CmoSpendTable } from "./cmo-spend-table";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "en", messages: en, namespace } as never),
  getFormatter: async () => createFormatter({ locale: "en" }),
}));

const bot = (
  overrides: Partial<AdminCmoSpend["bots"][number]>,
): AdminCmoSpend["bots"][number] => ({
  sokoBotId: "bot_1",
  businessName: "nmkr.io",
  evalLane: false,
  ownerEmail: "owner@nmkr.io",
  turns: 4,
  totalUsd: 2,
  llmUsd: 2,
  overheadUsd: 0,
  picturesCredits: 0,
  picturesUsd: 0,
  shortVideosCredits: 0,
  shortVideosUsd: 0,
  talkingVideosCredits: 0,
  talkingVideosUsd: 0,
  mediaCredits: 0,
  mediaUsd: 0,
  imagesCredits: 0,
  chargedCredits: 10,
  bySource: [],
  tools: [],
  planChecks: {
    checked: 0,
    withProblems: 0,
    drifted: 0,
    unavailable: 0,
    last: null,
  },
  ...overrides,
});

describe("CmoSpendTable", () => {
  it("offers eval Cusos behind a link that keeps the period", async () => {
    render(
      await CmoSpendTable({
        spend: { since: "2026-10-26T00:00:00.000Z", bots: [bot({})] },
        days: 7,
        periods: [7, 30],
        withEvals: false,
      }),
    );

    expect(
      screen
        .getByRole("link", { name: "Show eval Cusos" })
        .getAttribute("href"),
    ).toBe("/admin/cmo-spend?days=7&evals=include");
    expect(screen.queryByText("Eval")).toBeNull();
  });

  it("tags eval Cusos and keeps them in the period links when shown", async () => {
    render(
      await CmoSpendTable({
        spend: {
          since: "2026-10-26T00:00:00.000Z",
          bots: [bot({}), bot({ sokoBotId: "bot_eval", evalLane: true })],
        },
        days: 30,
        periods: [7, 30],
        withEvals: true,
      }),
    );

    expect(screen.getByText("Eval")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Hide eval Cusos" })
        .getAttribute("href"),
    ).toBe("/admin/cmo-spend?days=30");
    expect(
      screen.getByRole("link", { name: "7 days" }).getAttribute("href"),
    ).toBe("/admin/cmo-spend?days=7&evals=include");
  });

  it("renders summary totals and table columns for total USD, LLM, pictures, short videos, and talking videos", async () => {
    render(
      await CmoSpendTable({
        spend: {
          since: "2026-11-01T00:00:00.000Z",
          bots: [
            bot({
              sokoBotId: "bot_alpha",
              businessName: "alpha.io",
              ownerEmail: "alice@alpha.io",
              turns: 3,
              llmUsd: 1.5,
              picturesCredits: 20,
              picturesUsd: 0.2,
              shortVideosCredits: 40,
              shortVideosUsd: 0.4,
              talkingVideosCredits: 200,
              talkingVideosUsd: 2.0,
              mediaCredits: 260,
              mediaUsd: 2.6,
              imagesCredits: 260,
              totalUsd: 4.1,
              chargedCredits: 300,
              bySource: [
                {
                  source: "openai/gpt-6",
                  costUsd: 1.4,
                  calls: 3,
                  inputTokens: 8000,
                  outputTokens: 2000,
                },
              ],
              overheadUsd: 0.1,
            }),
            bot({
              sokoBotId: "bot_beta",
              businessName: "beta.io",
              ownerEmail: "bob@beta.io",
              turns: 0,
              llmUsd: 0,
              picturesCredits: 10,
              picturesUsd: 0.1,
              shortVideosCredits: 0,
              shortVideosUsd: 0,
              talkingVideosCredits: 0,
              talkingVideosUsd: 0,
              mediaCredits: 10,
              mediaUsd: 0.1,
              imagesCredits: 10,
              totalUsd: 0.1,
              chargedCredits: 10,
            }),
          ],
        },
        days: 30,
        periods: [7, 30, 90],
        withEvals: false,
      }),
    );

    expect(
      screen.getByText(/2 CMO bots spent \$4\.20 and charged 310 credits\./),
    ).toBeTruthy();

    const summarySection = screen.getByRole("region", { name: "Spend totals" });
    expect(within(summarySection).getByText("Total USD")).toBeTruthy();
    expect(within(summarySection).getByText("$4.20")).toBeTruthy();
    expect(
      within(summarySection).getByText("$1.50 LLM · $2.70 media"),
    ).toBeTruthy();
    expect(within(summarySection).getByText("$1.50")).toBeTruthy();
    expect(within(summarySection).getByText("10,000 tokens")).toBeTruthy();
    expect(within(summarySection).getByText("$0.300")).toBeTruthy();
    expect(within(summarySection).getByText("30 credits")).toBeTruthy();
    expect(within(summarySection).getByText("$0.400")).toBeTruthy();
    expect(within(summarySection).getByText("40 credits")).toBeTruthy();
    expect(within(summarySection).getByText("$2.00")).toBeTruthy();
    expect(within(summarySection).getByText("200 credits")).toBeTruthy();

    const table = screen.getByRole("table");
    for (const heading of [
      "Total USD",
      "LLM",
      "Pictures",
      "Short videos",
      "Talking videos",
    ]) {
      expect(
        within(table).getByRole("columnheader", { name: heading }),
      ).toBeTruthy();
    }

    const alphaRow = screen
      .getByRole("link", { name: "alpha.io" })
      .closest("tr")!;
    expect(within(alphaRow).getByText("$4.10")).toBeTruthy();
    expect(within(alphaRow).getByText("20 credits")).toBeTruthy();
    expect(within(alphaRow).getByText("Pictures · 20 credits")).toBeTruthy();
    expect(
      within(alphaRow).getByText("Short videos · 40 credits"),
    ).toBeTruthy();
    expect(
      within(alphaRow).getByText("Talking videos · 200 credits"),
    ).toBeTruthy();

    // Bots with zero turns still show when media or charges occurred.
    const betaRow = screen
      .getByRole("link", { name: "beta.io" })
      .closest("tr")!;
    expect(within(betaRow).getByText("10 credits")).toBeTruthy();
  });
});
