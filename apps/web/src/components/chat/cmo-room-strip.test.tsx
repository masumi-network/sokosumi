import type { CmoOverview } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CmoRoomStripContent } from "./cmo-room-strip";

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { user: { id: "owner" }, session: {} } }),
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_CMO_APP_URL: "https://app.cmo.xyz",
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations:
    () => (key: string, values?: Record<string, string | number>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    number: (value: number) => String(value),
    dateTime: (date: Date) => date.toISOString().slice(0, 10),
  }),
}));

function makeOverview(overrides: Partial<CmoOverview> = {}): CmoOverview {
  return {
    projectId: "project-1",
    subscriptionActive: true,
    billing: { availableCredits: 100 },
    channels: [{ id: "ch-1", provider: "linkedin" }],
    strategyVersion: {
      id: "v-1",
      approvedAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    },
    production: {
      state: "running",
      ready: 12,
      total: 24,
      written: 20,
      pictured: 6,
      needPictures: 12,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
    brandBrain: {
      summary: "Developer platform for digital collectibles.",
      voice: { tone: "Direct and technical" },
      audience: ["Web3 founders", "Game studios"],
      competitors: [{ name: "Crossmint" }],
    },
    strategy: {
      goals: ["Drive 50 API signups"],
      audience: "Engineering leads",
      positioning: "Fastest minting API",
      channels: [{ channel: "linkedin" }, { channel: "x" }],
      calendar: [
        {
          id: "c-1",
          date: "2026-12-02",
          channel: "linkedin",
          format: "image_post",
          title: "Case study",
          status: "scheduled",
        },
        {
          id: "c-2",
          date: "2026-12-05",
          channel: "seo",
          format: "article",
          title: "Minting guide",
          status: "draft",
        },
      ],
      previews: [
        {
          kind: "post",
          title: "Why teams switch",
          body: "Shipping minting in 15 minutes.",
        },
      ],
    },
    approvedStrategy: null,
    ...overrides,
  } as unknown as CmoOverview;
}

describe("CmoRoomStripContent", () => {
  it("shows live month progress and toggles Strategy (with mini calendar) and Brand Brain panels", async () => {
    const user = userEvent.setup();
    render(<CmoRoomStripContent overview={makeOverview()} />);

    expect(screen.getByTestId("cmo-room-strip")).toBeInTheDocument();
    expect(screen.getByText("statusMaking")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "strategyButton" }));
    expect(screen.getByTestId("cmo-room-strategy-panel")).toBeInTheDocument();
    expect(screen.getByText("Drive 50 API signups")).toBeInTheDocument();
    expect(screen.getByText("LinkedIn")).toBeInTheDocument();
    expect(screen.getByText("Why teams switch")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "openFullStrategy" }),
    ).toHaveAttribute("href", "https://app.cmo.xyz/strategy?project=project-1");

    await user.click(screen.getByRole("button", { name: "brandBrainButton" }));
    expect(
      screen.queryByTestId("cmo-room-strategy-panel"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("cmo-room-brand-brain-panel"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Developer platform for digital collectibles."),
    ).toBeInTheDocument();
    expect(screen.getByText("Direct and technical")).toBeInTheDocument();
    expect(screen.getByText("Crossmint")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "openBrandBrain" }),
    ).toHaveAttribute(
      "href",
      "https://app.cmo.xyz/brand-brain?project=project-1",
    );
  });

  it("shows waiting-for-approval status and routes CTA to CMO strategy when unapproved", () => {
    render(
      <CmoRoomStripContent
        overview={makeOverview({
          strategyVersion: {
            id: "v-2",
            approvedAt: null,
            updatedAt: new Date("2026-12-01T00:00:00Z"),
          } as never,
        })}
      />,
    );

    expect(screen.getByText("statusWaitingApproval")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "reviewStrategyInCmo" }),
    ).toHaveAttribute("href", "https://app.cmo.xyz/strategy?project=project-1");
  });
});
