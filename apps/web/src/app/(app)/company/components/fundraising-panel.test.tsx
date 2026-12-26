import type { Company, CompanyRound } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import messages from "../../../../../messages/en.json";
import { FundraisingPanel } from "./fundraising-panel";

vi.mock("../use-company", () => ({
  useCompany: () => ({ data: undefined }),
  useCompanyWrite: () => ({ run: vi.fn(), busy: false }),
  useCompanyOrganization: () => null,
}));

const round: CompanyRound = {
  id: "r1",
  name: "Seed",
  targetUsd: 1_000_000,
  preMoneyUsd: 5_000_000,
  instrument: "SAFE",
  status: "OPEN",
  closeDate: null,
};

const COMPANY: Company = {
  access: { role: "owner", manage: true, compensation: true },
  profile: { profile: null, source: "none" },
  people: [],
  leave: [],
  rounds: [],
  committedUsd: null,
  fundraisingEnabled: false,
  rooms: [],
  generatedAt: new Date(0),
};

function renderPanel(rounds: CompanyRound[]) {
  const company: Company = { ...COMPANY, rounds };
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <FundraisingPanel company={company} />
    </NextIntlClientProvider>,
  );
}

describe("FundraisingPanel round pricing", () => {
  it("shows post-money and the share sold on a round", () => {
    renderPanel([round]);

    const line = screen.getByText("If priced at target: $6M post · 16.7% sold");
    expect(line).toBeVisible();
    // "16.7% sold" never wraps apart.
    expect(line.textContent).toContain("16.7%\u00a0sold");
  });

  it("shows nothing priced without a pre-money", () => {
    renderPanel([{ ...round, preMoneyUsd: null }]);

    expect(screen.queryByText(/If priced at target/)).toBeNull();
  });

  it("recalculates in the round dialog as amounts change", () => {
    renderPanel([round]);
    fireEvent.click(screen.getByRole("button", { name: "Edit round" }));

    expect(screen.getByText(/worth \$6,000,000 .* own 16\.7%/)).toBeVisible();

    fireEvent.change(screen.getByLabelText("Target (USD)"), {
      target: { value: "" },
    });
    expect(
      screen.getByText(
        "Add a target and a pre-money to see the post-money and the share sold.",
      ),
    ).toBeVisible();

    fireEvent.change(screen.getByLabelText("Target (USD)"), {
      target: { value: "$5,000,000" },
    });
    expect(screen.getByText(/worth \$10,000,000 .* own 50%/)).toBeVisible();
  });
});
