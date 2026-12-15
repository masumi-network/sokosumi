import type { OmiOverview } from "@sokosumi/core-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import en from "@/messages/en.json";

const {
  routerRefreshMock,
  syncOmiActionMock,
  refreshOmiDailySummaryActionMock,
  toastSuccessMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
  syncOmiActionMock: vi.fn(),
  refreshOmiDailySummaryActionMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefreshMock }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/actions/omi/action", () => ({
  syncOmiAction: syncOmiActionMock,
  refreshOmiDailySummaryAction: refreshOmiDailySummaryActionMock,
}));

vi.mock("@/hooks/effects/use-omi-auto-sync", () => ({
  useOmiAutoSync: vi.fn(),
}));

import { OmiView } from "./omi-view.client";

function buildOverview(overrides: Partial<OmiOverview> = {}): OmiOverview {
  const recordedAt = new Date("2026-12-11T09:30:00.000Z");
  return {
    enabled: true,
    webhookPath: "/v1/webhooks/omi",
    timezone: "Europe/Berlin",
    apiSyncConfigured: true,
    webhookConfigured: true,
    selectedDate: "2026-12-11",
    days: [
      {
        date: "2026-12-11",
        snippetCount: 1,
        headline: "Focused launch planning",
      },
    ],
    dailySummary: {
      id: "daily_1",
      date: "2026-12-11",
      headline: "Focused launch planning",
      summary: "Aligned on Omi beta rollout and webhook verification.",
      highlights: ["Finalized low-cost STT pipeline"],
      actionItems: ["Configure Omi developer mode webhook"],
      snippetCount: 1,
      lastSnippetAt: recordedAt,
      costUsd: 0.0002,
      createdAt: recordedAt,
      updatedAt: recordedAt,
    },
    snippets: [
      {
        id: "snip_1",
        externalId: "ext_1",
        sessionId: null,
        source: "memory_webhook",
        recordedAt,
        durationSeconds: 95,
        audioBlobUrl: null,
        transcript: "You: Let's verify the Omi webhook on mainnet today.",
        title: "Omi webhook check",
        summary: "Plan to verify Omi webhook on mainnet.",
        keyPoints: ["Verify webhook secret"],
        actionItems: ["Paste URL in Omi app"],
        category: "work",
        status: "summarized",
        error: null,
        costUsd: 0.0003,
        createdAt: recordedAt,
        updatedAt: recordedAt,
      },
    ],
    stats: {
      totalSnippets: 1,
      daySnippets: 1,
      dayDurationSeconds: 95,
      dayCostUsd: 0.0005,
      totalCostUsd: 0.0005,
    },
    lastSyncedAt: recordedAt,
    ...overrides,
  };
}

function renderOmiView(overview: OmiOverview = buildOverview()) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="Europe/Berlin"
      formats={createFormats()}
      messages={{ App: { Omi: en.App.Omi } }}
    >
      <OmiView
        overview={overview}
        webhookEndpointUrl="https://api.sokosumi.com/v1/webhooks/omi?secret=YOUR_OMI_WEBHOOK_SECRET"
      />
    </NextIntlClientProvider>,
  );
}

describe("OmiView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders summary of the day, snippets, and expandable transcript", () => {
    renderOmiView();

    expect(screen.getByRole("heading", { name: "Omi" })).toBeInTheDocument();
    expect(screen.getByText("Focused launch planning")).toBeInTheDocument();
    expect(
      screen.getByText("Aligned on Omi beta rollout and webhook verification."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Finalized low-cost STT pipeline"),
    ).toBeInTheDocument();
    expect(screen.getByText("Omi webhook check")).toBeInTheDocument();

    // Transcript starts collapsed and expands on click.
    expect(
      screen.queryByText("You: Let's verify the Omi webhook on mainnet today."),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /show transcript/i }));
    expect(
      screen.getByText("You: Let's verify the Omi webhook on mainnet today."),
    ).toBeInTheDocument();
  });

  it("toggles webhook setup panel and triggers sync and daily summary refresh actions", async () => {
    syncOmiActionMock.mockResolvedValue({
      ok: true,
      value: {
        fetched: 2,
        imported: 1,
        summarized: 1,
        refreshedDates: ["2026-12-11"],
        lastSyncedAt: new Date("2026-12-11T10:00:00.000Z"),
        warning: null,
      },
    });
    refreshOmiDailySummaryActionMock.mockResolvedValue({
      ok: true,
      value: {
        ...buildOverview().dailySummary,
        headline: "Updated evening brief",
      },
    });

    renderOmiView();

    fireEvent.click(screen.getByRole("button", { name: /webhook setup/i }));
    expect(
      screen.getByText(
        "https://api.sokosumi.com/v1/webhooks/omi?secret=YOUR_OMI_WEBHOOK_SECRET",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /sync now/i }));
    await waitFor(() => {
      expect(syncOmiActionMock).toHaveBeenCalledTimes(1);
      expect(toastSuccessMock).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole("button", { name: /refresh summary/i }));
    await waitFor(() => {
      expect(refreshOmiDailySummaryActionMock).toHaveBeenCalledWith(
        "2026-12-11",
      );
      expect(screen.getByText("Updated evening brief")).toBeInTheDocument();
    });
  });

  it("renders empty state when a day has no snippets", () => {
    renderOmiView(
      buildOverview({
        dailySummary: null,
        snippets: [],
        stats: {
          totalSnippets: 0,
          daySnippets: 0,
          dayDurationSeconds: 0,
          dayCostUsd: 0,
          totalCostUsd: 0,
        },
      }),
    );

    expect(
      screen.getByText("No voice snippets for this day"),
    ).toBeInTheDocument();
  });
});
