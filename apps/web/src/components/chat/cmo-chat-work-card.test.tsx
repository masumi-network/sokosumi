import type { CmoChatWorkItem } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CmoChatWorkCard } from "./cmo-chat-work-card";

const copyText = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/hooks/use-clipboard", () => ({
  copyTextWithToast: copyText,
}));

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
  }),
}));

function baseWork(overrides: Partial<CmoChatWorkItem>): CmoChatWorkItem {
  return {
    id: "work-1",
    kind: "table",
    state: "ready",
    at: new Date("2026-12-10T12:00:00Z"),
    title: "Prospects",
    url: null,
    by: null,
    text: null,
    readable: false,
    files: [],
    table: null,
    people: [],
    total: null,
    steps: [],
    turnId: null,
    sourceTurnId: "turn-1",
    ...overrides,
  };
}

describe("CmoChatWorkCard", () => {
  it("renders a data table and expands all rows on Show all", async () => {
    const user = userEvent.setup();
    const loadTable = vi.fn(async () => ({
      columns: ["Company", "Stage"],
      rows: [
        ["Acme", "Series A"],
        ["Beta", "Seed"],
      ],
      total: 2,
    }));

    render(
      <CmoChatWorkCard
        projectId="project-1"
        loadText={vi.fn(async () => null)}
        loadTable={loadTable}
        work={baseWork({
          kind: "table",
          title: "Target accounts",
          readable: true,
          table: {
            columns: ["Company", "Stage"],
            rows: [["Acme", "Series A"]],
            total: 2,
          },
        })}
      />,
    );

    expect(screen.getByTestId("cmo-work-table-card")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "showAll" }));
    expect(loadTable).toHaveBeenCalledWith("work-1");
    expect(await screen.findByText("Beta")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "showLess" }));
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
  });

  it("renders contacts list with overflow count", () => {
    render(
      <CmoChatWorkCard
        projectId="project-1"
        loadText={vi.fn(async () => null)}
        loadTable={vi.fn(async () => null)}
        work={baseWork({
          kind: "contacts",
          title: "Podcast hosts",
          people: [{ name: "Ada Lovelace", detail: "Host, Tech Weekly" }],
          total: 8,
        })}
      />,
    );

    expect(screen.getByTestId("cmo-work-contacts-card")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("Host, Tech Weekly")).toBeInTheDocument();
    expect(screen.getByText('andMore:{"count":"7"}')).toBeInTheDocument();
  });

  it("renders SEO before/after Google snippet diff with copy button", async () => {
    const user = userEvent.setup();
    render(
      <CmoChatWorkCard
        projectId="project-1"
        loadText={vi.fn(async () => null)}
        loadTable={vi.fn(async () => null)}
        work={baseWork({
          kind: "seo_saved",
          title: "Saved to your SEO page",
          suggestions: [
            {
              id: "seo-1",
              kind: "page_change",
              title: "Sharpen pricing page title",
              keyword: "nft minting api",
              pageUrl: "https://nmkr.io/pricing",
              why: "Includes primary search term.",
              element: "title",
              currentText: "Pricing",
              newText: "NFT Minting API Pricing | NMKR",
              hasDraft: false,
            },
          ],
        })}
      />,
    );

    expect(screen.getByTestId("cmo-work-seo-card")).toBeInTheDocument();
    expect(screen.getByText("Pricing")).toBeInTheDocument();
    expect(
      screen.getByText("NFT Minting API Pricing | NMKR"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "copy" }));
    expect(copyText).toHaveBeenCalledWith(
      "NFT Minting API Pricing | NMKR",
      expect.any(Object),
    );
    expect(screen.getByRole("link", { name: "openSeoInCmo" })).toHaveAttribute(
      "href",
      "https://app.cmo.xyz/seo?project=project-1",
    );
  });

  it("renders background run steps and opens full text on Read it", async () => {
    const user = userEvent.setup();
    const loadText = vi.fn(async () => "Full completed audit report body.");

    render(
      <CmoChatWorkCard
        projectId="project-1"
        loadText={loadText}
        loadTable={vi.fn(async () => null)}
        work={baseWork({
          kind: "run",
          state: "ready",
          title: "Q4 messaging review",
          text: "Short excerpt...",
          readable: true,
          steps: [
            { label: "Read Brand Brain", state: "done" },
            { label: "Draft recommendations", state: "now" },
          ],
        })}
      />,
    );

    expect(screen.getByTestId("cmo-work-words-card")).toBeInTheDocument();
    expect(screen.getByText("Read Brand Brain")).toBeInTheDocument();
    expect(screen.getByText("Short excerpt...")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "readIt" }));
    expect(loadText).toHaveBeenCalledWith("work-1");
    expect(
      await screen.findByText("Full completed audit report body."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "close" }));
    expect(screen.getByText("Short excerpt...")).toBeInTheDocument();
  });
});
