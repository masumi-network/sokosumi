import type { ChatResultAvailable, CmoOverview } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CmoReportPreviewCard } from "./cmo-report-preview-card";

const mockCmoRoom = vi.hoisted(() => ({
  value: null as {
    projectId: string;
    overview: CmoOverview | null;
    work: never[];
    inlineWorkByTurnId: Map<string, never[]>;
  } | null,
}));

vi.mock("./cmo-room-context", () => ({
  useCmoRoomContext: () => mockCmoRoom.value,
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
    dateTime: (date: Date) => date.toISOString(),
  }),
}));

function makeReportResult(
  overrides: Partial<ChatResultAvailable> = {},
): ChatResultAvailable {
  return {
    id: "card-1",
    state: "available",
    capturedAt: new Date("2026-12-10T16:10:00Z"),
    kind: "cmo_report",
    title: "NMKR's posts still need checking",
    status: "Production",
    summary: null,
    sourceHref: "/projects/project-1",
    details: [],
    outputs: [],
    cmoReport: {
      projectId: "project-1",
      kind: "production",
      headline: "NMKR's posts still need checking",
      results: null,
      done: [],
      upNext: [],
      changes: [],
      awaitsApproval: false,
      revertedAt: null,
    },
    ...overrides,
  };
}

describe("CmoReportPreviewCard", () => {
  beforeEach(() => {
    mockCmoRoom.value = null;
  });

  it("renders a live production progress card with stages, progress bar, and CMO calendar link", () => {
    mockCmoRoom.value = {
      projectId: "project-1",
      work: [],
      inlineWorkByTurnId: new Map(),
      overview: {
        projectId: "project-1",
        production: {
          state: "running",
          ready: 18,
          total: 30,
          written: 24,
          pictured: 8,
          needPictures: 15,
          finishedAt: null,
          pillars: null,
          level: "all_in",
          beyondPlan: [],
          parkedForChannel: [],
          withoutPicture: ["post-9"],
          retryAt: null,
          writerFailed: false,
          floor: null,
        },
        approvedStrategy: null,
        strategy: null,
      } as unknown as CmoOverview,
    };

    render(<CmoReportPreviewCard result={makeReportResult()} />);

    const card = screen.getByTestId("cmo-report-card");
    expect(card).toHaveAttribute("data-cmo-report-kind", "production");
    expect(screen.getByText("production.makingTitle")).toBeInTheDocument();
    expect(
      screen.getByText("NMKR's posts still need checking"),
    ).toBeInTheDocument();
    const progress = screen.getByRole("progressbar");
    expect(progress).toHaveAttribute("aria-valuenow", "67");
    expect(
      screen.getByRole("link", { name: /openCmo\.production/i }),
    ).toHaveAttribute("href", "https://app.cmo.xyz/calendar?project=project-1");
    expect(screen.queryAllByRole("heading")).toHaveLength(0);
  });

  it("renders a weekly report with results, done checklist, changed badges, and reverted styling", () => {
    render(
      <CmoReportPreviewCard
        result={makeReportResult({
          title: "Week 2 review",
          status: "Reverted",
          cmoReport: {
            projectId: "project-1",
            kind: "weekly",
            headline: "Week 2 review",
            results: "14,200 views across LinkedIn and X.",
            done: ["Published 12 LinkedIn posts", "Refreshed homepage copy"],
            upNext: ["Draft Q1 launch thread"],
            changes: ["Shift two X posts to case studies"],
            awaitsApproval: false,
            revertedAt: new Date("2026-12-10T18:00:00Z"),
          },
        })}
      />,
    );

    expect(screen.getByText("titles.weekly")).toBeInTheDocument();
    expect(
      screen.getByText("14,200 views across LinkedIn and X."),
    ).toBeInTheDocument();
    expect(screen.getByText("Published 12 LinkedIn posts")).toBeInTheDocument();
    expect(screen.getByText("Draft Q1 launch thread")).toBeInTheDocument();
    const changedText = screen.getByText("Shift two X posts to case studies");
    expect(changedText).toHaveClass("line-through");
    expect(
      screen.getByRole("link", { name: /openCmo\.weekly/i }),
    ).toHaveAttribute("href", "https://app.cmo.xyz/results?project=project-1");
  });

  it("renders a request report as a compact checklist note", () => {
    render(
      <CmoReportPreviewCard
        result={makeReportResult({
          title: "Updated Friday's announcement",
          status: "Request",
          cmoReport: {
            projectId: "project-1",
            kind: "request",
            headline: "Updated Friday's announcement",
            results: null,
            done: ["Rewrote LinkedIn hook", "Attached new product shot"],
            upNext: ["Schedule X thread for 10:00"],
            changes: [],
            awaitsApproval: false,
            revertedAt: null,
          },
        })}
      />,
    );

    const card = screen.getByTestId("cmo-report-card");
    expect(card).toHaveAttribute("data-cmo-report-kind", "request");
    expect(screen.getByText("Rewrote LinkedIn hook")).toBeInTheDocument();
    expect(screen.getByText("Schedule X thread for 10:00")).toBeInTheDocument();
  });

  it("falls back cleanly when a historical snapshot lacks cmoReport", () => {
    render(
      <CmoReportPreviewCard
        result={makeReportResult({
          title: "Daily check-in",
          status: "Daily",
          cmoReport: undefined,
          details: [
            { label: "Done", value: "Replied to 3 comments" },
            { label: "Up next", value: "Publish tomorrow's post" },
          ],
        })}
      />,
    );

    expect(screen.getByText("titles.daily")).toBeInTheDocument();
    expect(screen.getByText("Replied to 3 comments")).toBeInTheDocument();
    expect(screen.getByText("Publish tomorrow's post")).toBeInTheDocument();
  });
});
