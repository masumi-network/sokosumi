import type { SokoBotUsage } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../../messages/en.json";
import { UsageSummary } from "./usage-summary";

const usage: SokoBotUsage = {
  turns: 12,
  inputTokens: 40_000,
  outputTokens: 2_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 42_000,
  costUsd: 0.31,
  billableCostUsd: 0.31,
  credits: 31,
  delegatedCredits: 116,
  totalCredits: 147,
};

function renderUsage(detailed: boolean, over: Partial<SokoBotUsage> = {}) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={messages}
      formats={createFormats("h12")}
    >
      <UsageSummary usage={{ ...usage, ...over }} detailed={detailed} />
    </NextIntlClientProvider>,
  );
}

describe("UsageSummary", () => {
  it("shows one total with its split, and tokens, without model cost", () => {
    renderUsage(false);

    expect(screen.getByText("147")).toBeTruthy();
    expect(
      screen.getByText(
        "31 by the assistant itself · 116 on Coworkers and Agents",
      ),
    ).toBeTruthy();
    expect(screen.getByText("40,000 in · 2,000 out")).toBeTruthy();
    expect(screen.queryByText("Model cost")).toBeNull();
    expect(screen.queryByText(/12 turns/)).toBeNull();
  });

  it("adds the model cost and turn count when detailed", () => {
    renderUsage(true);

    expect(screen.getByText("Model cost")).toBeTruthy();
    expect(screen.getByText(/over 12 turns/)).toBeTruthy();
  });

  it("counts cached tokens in the split so it adds up to the total", () => {
    renderUsage(false, {
      cacheReadTokens: 50_000,
      cacheWriteTokens: 8_000,
      totalTokens: 100_000,
    });

    expect(screen.getByText("100,000")).toBeTruthy();
    expect(
      screen.getByText("40,000 in · 58,000 cached · 2,000 out"),
    ).toBeTruthy();
  });

  it("calls tokens written to the cache cached, not reused", () => {
    renderUsage(false, {
      cacheReadTokens: 0,
      cacheWriteTokens: 8_000,
      totalTokens: 50_000,
    });

    expect(
      screen.getByText("40,000 in · 8,000 cached · 2,000 out"),
    ).toBeTruthy();
    expect(screen.queryByText(/reused/)).toBeNull();
  });
});
