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

function renderUsage() {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={messages}
      formats={createFormats("h12")}
    >
      <UsageSummary usage={usage} />
    </NextIntlClientProvider>,
  );
}

describe("UsageSummary", () => {
  it("shows one total with its split, tokens, model cost and turns", () => {
    renderUsage();

    expect(screen.getByText("147")).toBeTruthy();
    expect(
      screen.getByText(
        /31 by the assistant itself · 116 on Coworkers and Agents · .*12 turns/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("40,000 in · 2,000 out")).toBeTruthy();
    expect(screen.getByText("Model cost")).toBeTruthy();
  });
});
