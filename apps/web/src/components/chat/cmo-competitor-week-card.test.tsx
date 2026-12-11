import type { CmoCompetitorWeek } from "@sokosumi/utils";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CmoCompetitorWeekCard } from "./cmo-competitor-week-card";

vi.mock("./cmo-room-context", () => ({
  useCmoRoomContext: () => ({
    projectId: "project-1",
    overview: null,
    work: [],
    inlineWorkByTurnId: new Map(),
  }),
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_CMO_APP_URL: "https://app.cmo.xyz",
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const week: CmoCompetitorWeek = {
  checkDay: "2026-12-10",
  moves: [
    {
      competitor: "Acme",
      text: "Raised Starter tier from $29 to $49/mo.",
      source: { label: "acme.com/pricing", url: "https://acme.com/pricing" },
      big: true,
      meaning: "Their entry price is now higher than yours.",
      move: "Publish a side-by-side pricing post on LinkedIn.",
    },
    {
      competitor: "BetaCorp",
      text: "Shipped a Zapier integration.",
      source: null,
      big: false,
    },
  ],
};

describe("CmoCompetitorWeekCard", () => {
  it("renders moves, source links, major-move callouts, and CMO/Competitors links", () => {
    render(<CmoCompetitorWeekCard week={week} />);

    expect(screen.getByTestId("cmo-competitor-week-card")).toBeInTheDocument();
    expect(screen.getByText("2026-12-10")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "acme.com/pricing" }),
    ).toHaveAttribute("href", "https://acme.com/pricing");
    expect(
      screen.getByText(/Their entry price is now higher than yours\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Publish a side-by-side pricing post on LinkedIn\./),
    ).toBeInTheDocument();
    expect(screen.getByText("BetaCorp")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "openCmo" })).toHaveAttribute(
      "href",
      "https://app.cmo.xyz/competitors?project=project-1",
    );
    expect(screen.getByRole("link", { name: "seeAll" })).toHaveAttribute(
      "href",
      "/competitors",
    );
  });
});
