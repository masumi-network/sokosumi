// @vitest-environment happy-dom

import type { CmoCommercial, CmoOverview } from "@sokosumi/core-client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { overview as baseOverview } from "../../app/design-system/app/fixtures";
import { commercialCalendarId } from "../../lib/commercials";
import { CalendarPage } from "./calendar-page";
import type { DraftActions } from "./draft-post";

vi.mock("motion/react", () => {
  const plain =
    (Tag: "div" | "aside") =>
    ({
      initial: _initial,
      animate: _animate,
      exit: _exit,
      transition: _transition,
      ...rest
    }: Record<string, unknown>) => <Tag {...rest} />;
  return {
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    motion: { div: plain("div"), aside: plain("aside") },
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const drafts: DraftActions = {
  approve: vi.fn(async () => null),
  decline: vi.fn(async () => null),
  edit: vi.fn(async () => null),
  tikTokCreator: async () => ({ creator: null, error: null }),
};

const COMMERCIAL_READY: CmoCommercial = {
  id: "019b1c2d-3e4f-7a8b-9c0d-111122223333",
  week: "2026-11-09",
  slotIndex: 0,
  scheduledDate: "2026-11-09",
  status: "COMPLETED",
  canRetry: false,
  title: "Commercial: Launch stories",
  angle: "Open on the result.",
  pillar: "Launch stories",
  caption: null,
  videoUrl: "https://blob.example/commercial-mon.mp4",
  posterUrl: null,
  durationSeconds: 30,
  aspectRatio: "9:16",
  error: null,
  createdAt: new Date("2026-11-09T08:00:00Z"),
  linkedPosts: [
    {
      id: "post-ig-1",
      provider: "instagram",
      status: "SCHEDULED",
      scheduledAt: new Date("2026-11-10T14:00:00Z"),
      publishedUrl: null,
      needsConfirmation: false,
    },
  ],
};

const COMMERCIAL_RUNNING: CmoCommercial = {
  id: "019b1c2d-3e4f-7a8b-9c0d-444455556666",
  week: "2026-11-09",
  slotIndex: 1,
  scheduledDate: "2026-11-11",
  status: "RUNNING",
  canRetry: false,
  title: "Commercial: How we build",
  angle: null,
  pillar: "How we build",
  caption: null,
  videoUrl: null,
  posterUrl: null,
  durationSeconds: 30,
  aspectRatio: "9:16",
  error: null,
  createdAt: new Date("2026-11-11T08:00:00Z"),
  linkedPosts: [],
};

const COMMERCIAL_FAILED: CmoCommercial = {
  id: "019b1c2d-3e4f-7a8b-9c0d-777788889999",
  week: "2026-11-09",
  slotIndex: 2,
  scheduledDate: "2026-11-13",
  status: "FAILED",
  canRetry: true,
  title: "Commercial: Launch stories",
  angle: null,
  pillar: "Launch stories",
  caption: null,
  videoUrl: null,
  posterUrl: null,
  durationSeconds: 30,
  aspectRatio: "9:16",
  error: "Video provider timed out.",
  createdAt: new Date("2026-11-13T08:00:00Z"),
  linkedPosts: [],
};

function withCommercials(
  commercials: CmoCommercial[],
  channels: CmoOverview["channels"] = [
    ...baseOverview.channels,
    {
      id: "ch-ig",
      provider: "instagram",
      handle: "@acme",
      displayName: "Acme",
      status: "ACTIVE",
      personalProfile: false,
    },
    {
      id: "ch-tt",
      provider: "tiktok",
      handle: "@acme",
      displayName: "Acme",
      status: "ACTIVE",
      personalProfile: false,
    },
    {
      id: "ch-yt",
      provider: "youtube",
      handle: "@acme",
      displayName: "Acme",
      status: "ACTIVE",
      personalProfile: false,
    },
  ],
): CmoOverview {
  return {
    ...baseOverview,
    channels,
    commercials,
  };
}

it("surfaces completed, rendering, and failed weekly commercials on Calendar with Commercials filter", async () => {
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials([
          COMMERCIAL_READY,
          COMMERCIAL_RUNNING,
          COMMERCIAL_FAILED,
        ])}
        drafts={drafts}
        onAsk={async () => {}}
        onScheduleCommercial={async () => null}
      />,
    ),
  );

  expect(container.textContent).toContain("Commercials3");
  expect(container.textContent).toContain("Commercial: Launch stories");
  expect(container.textContent).toContain("Rendering video");
  expect(container.textContent).toContain("Couldn't render");
  expect(container.textContent).toContain("On Instagram Reels");
  if (baseOverview.timeZone) {
    expect(container.querySelector(".cal-status-bar")?.textContent).toContain(
      baseOverview.timeZone,
    );
  }

  // Filter to Commercials only.
  const commercialsFilter = [
    ...container.querySelectorAll<HTMLButtonElement>(".cal-filter"),
  ].find((btn) => btn.textContent?.includes("Commercials"));
  expect(commercialsFilter).toBeDefined();
  await act(async () => commercialsFilter?.click());

  expect(container.textContent).toContain("Commercial: Launch stories");
  expect(container.textContent).not.toContain("Why we built it");

  // Symmetric cross-filtering: Commercials filter updates pillar counts, and picking a pillar updates Commercials count.
  const launchPillarFilter = [
    ...container.querySelectorAll<HTMLButtonElement>(".cal-filter"),
  ].find((btn) => btn.textContent?.includes("Launch stories"));
  expect(launchPillarFilter?.textContent).toContain("Launch stories");
  expect(launchPillarFilter?.textContent).toContain("(2)");
  await act(async () => launchPillarFilter?.click());
  expect(commercialsFilter?.textContent).toContain("Commercials2");

  // Filter by LinkedIn hides commercials.
  const linkedInFilter = [
    ...container.querySelectorAll<HTMLButtonElement>(".cal-filter"),
  ].find((btn) => btn.textContent?.includes("LinkedIn"));
  await act(async () => linkedInFilter?.click());
  expect(container.textContent).not.toContain("Commercial: Launch stories");
});

it("plays a completed commercial inline, offers Download MP4, and enforces TikTok confirmation notice", async () => {
  const onSchedule = vi.fn(async () => null);
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials([COMMERCIAL_READY])}
        drafts={drafts}
        onAsk={async () => {}}
        onScheduleCommercial={onSchedule}
        initialOpenId={commercialCalendarId(COMMERCIAL_READY.id)}
        now={new Date("2026-11-10T10:00:00Z")}
      />,
    ),
  );

  const sheet = container.querySelector(".sheet");
  expect(sheet).not.toBeNull();
  const video = sheet?.querySelector("video");
  expect(video?.getAttribute("src")).toBe(COMMERCIAL_READY.videoUrl);
  expect(video?.hasAttribute("controls")).toBe(true);

  const download = sheet?.querySelector<HTMLAnchorElement>("a[download]");
  expect(download?.textContent).toContain("Download MP4");
  expect(download?.getAttribute("href")).toBe(COMMERCIAL_READY.videoUrl);

  // Already scheduled Instagram shows in Scheduled channels and is disabled in picker.
  expect(sheet?.textContent).toContain("Scheduled channels");
  const igChip = [...sheet!.querySelectorAll<HTMLButtonElement>(".chip")].find(
    (btn) => btn.textContent?.includes("Instagram Reels"),
  );
  expect(igChip?.disabled).toBe(true);

  // Selecting TikTok shows clear confirmation warning and submits without scheduledAt.
  const ttChip = [...sheet!.querySelectorAll<HTMLButtonElement>(".chip")].find(
    (btn) => btn.textContent?.includes("TikTok"),
  );
  await act(async () => ttChip?.click());
  expect(sheet?.textContent).toContain("Needs confirmation on TikTok");

  const submit = sheet?.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  expect(submit?.textContent).toContain("Save TikTok draft");
  await act(async () => submit?.click());

  expect(onSchedule).toHaveBeenCalledWith(COMMERCIAL_READY.id, {
    channels: ["tiktok"],
    caption: "Acme: Launch stories.",
  });
});

it("shows Connect a channel prompt when no video-capable social channel is connected", async () => {
  const onConnect = vi.fn();
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials(
          [{ ...COMMERCIAL_READY, linkedPosts: [] }],
          [
            {
              id: "ch-li",
              provider: "linkedin",
              handle: "@acme",
              displayName: "Acme",
              status: "ACTIVE",
              personalProfile: false,
            },
          ],
        )}
        drafts={drafts}
        onAsk={async () => {}}
        onConnect={onConnect}
        onScheduleCommercial={async () => null}
        initialOpenId={commercialCalendarId(COMMERCIAL_READY.id)}
      />,
    ),
  );

  const sheet = container.querySelector(".sheet");
  expect(sheet?.textContent).toContain(
    "Connect Instagram, TikTok, YouTube or X to schedule this commercial.",
  );
  const connectBtn = [
    ...sheet!.querySelectorAll<HTMLButtonElement>("button"),
  ].find((btn) => btn.textContent?.includes("Connect a channel"));
  await act(async () => connectBtn?.click());
  expect(onConnect).toHaveBeenCalled();
});

it("omits TikTok from the empty-channel prompt when tiktokEnabled is false", async () => {
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{
          ...withCommercials([{ ...COMMERCIAL_READY, linkedPosts: [] }], []),
          tiktokEnabled: false,
        }}
        drafts={drafts}
        onAsk={async () => {}}
        onConnect={() => {}}
        onScheduleCommercial={async () => null}
        initialOpenId={commercialCalendarId(COMMERCIAL_READY.id)}
      />,
    ),
  );

  const sheet = container.querySelector(".sheet");
  expect(sheet?.textContent).toContain(
    "Connect Instagram, YouTube or X to schedule this commercial.",
  );
  expect(sheet?.textContent).not.toContain(
    "Connect Instagram, TikTok, YouTube or X",
  );
});

it("authorizes only the failed weekly slot on Calendar without a chat spend prompt", async () => {
  const onAsk = vi.fn<(text: string) => Promise<void>>(async () => {});
  const onOpenChat = vi.fn();
  const onRetryCommercial = vi.fn(
    async (_commercial: CmoCommercial): Promise<string | null> => null,
  );
  onRetryCommercial.mockResolvedValueOnce("Not enough credits.");
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials([COMMERCIAL_FAILED])}
        drafts={drafts}
        onAsk={onAsk}
        onOpenChat={onOpenChat}
        onRetryCommercial={onRetryCommercial}
        initialOpenId={commercialCalendarId(COMMERCIAL_FAILED.id)}
      />,
    ),
  );

  const sheet = container.querySelector(".sheet");
  expect(sheet).not.toBeNull();
  const retryBtn = [
    ...sheet!.querySelectorAll<HTMLButtonElement>("button"),
  ].find((btn) => btn.textContent?.includes("Ask Cuso to try again"));
  expect(retryBtn).toBeDefined();
  await act(async () => retryBtn?.click());

  expect(onRetryCommercial).toHaveBeenCalledExactlyOnceWith(COMMERCIAL_FAILED);
  expect(sheet?.textContent).toContain("up to 234 credits");
  expect(sheet?.querySelector('[role="alert"]')?.textContent).toBe(
    "Not enough credits.",
  );
  await act(async () => retryBtn?.click());
  expect(container.querySelector(".sheet")).toBeNull();
  expect(onAsk).not.toHaveBeenCalled();
  expect(onOpenChat).not.toHaveBeenCalled();
});

it("keeps the weekly spend decision with an owner or admin", async () => {
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{
          ...withCommercials([COMMERCIAL_FAILED]),
          viewerCanApprove: false,
        }}
        drafts={drafts}
        onAsk={async () => {}}
        onRetryCommercial={async () => null}
        initialOpenId={commercialCalendarId(COMMERCIAL_FAILED.id)}
      />,
    ),
  );
  expect(container.textContent).toContain("Video provider timed out.");
  expect(container.textContent).not.toContain("Ask Cuso to try again");
});

it.each([
  ["UNAVAILABLE", "Video unavailable"],
  ["CHECKING", "Checking render status"],
  ["FAILED", "Couldn't render"],
] as const)(
  "shows %s without offering an ineligible paid retry",
  async (status, label) => {
    await act(async () =>
      root.render(
        <CalendarPage
          overview={withCommercials([
            { ...COMMERCIAL_FAILED, status, canRetry: false },
          ])}
          drafts={drafts}
          onAsk={async () => {}}
          onRetryCommercial={async () => null}
          initialOpenId={commercialCalendarId(COMMERCIAL_FAILED.id)}
        />,
      ),
    );
    expect(container.querySelector(".sheet")?.textContent).toContain(label);
    expect(container.textContent).not.toContain("Ask Cuso to try again");
  },
);

it("opens a Chat target older than the recent commercial list", async () => {
  const loadCommercial = vi.fn(async () => COMMERCIAL_FAILED);
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials([COMMERCIAL_READY])}
        drafts={drafts}
        onAsk={async () => {}}
        loadCommercial={loadCommercial}
        initialOpenId={commercialCalendarId(COMMERCIAL_FAILED.id)}
      />,
    ),
  );
  expect(loadCommercial).toHaveBeenCalledWith(COMMERCIAL_FAILED.id);
  expect(container.querySelector(".sheet")?.textContent).toContain(
    "Video provider timed out.",
  );
});

it("leaves a different commercial's drawer open when an earlier retry finishes", async () => {
  const retry = Promise.withResolvers<null>();
  const onRetryCommercial = vi.fn(() => retry.promise);
  await act(async () =>
    root.render(
      <CalendarPage
        overview={withCommercials([COMMERCIAL_FAILED, COMMERCIAL_READY])}
        drafts={drafts}
        onAsk={async () => {}}
        onRetryCommercial={onRetryCommercial}
        initialOpenId={commercialCalendarId(COMMERCIAL_FAILED.id)}
      />,
    ),
  );
  const retryButton = [
    ...container.querySelectorAll<HTMLButtonElement>(".sheet button"),
  ].find((button) => button.textContent?.includes("Ask Cuso to try again"));
  await act(async () => retryButton?.click());
  expect(onRetryCommercial).toHaveBeenCalledOnce();
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".sheet-close")?.click(),
  );
  const other = [
    ...container.querySelectorAll<HTMLButtonElement>("button.cal-card"),
  ].find((button) => button.textContent?.includes("On Instagram Reels"));
  await act(async () => other?.click());
  expect(container.querySelector(".sheet video")?.getAttribute("src")).toBe(
    COMMERCIAL_READY.videoUrl,
  );
  await act(async () => retry.resolve(null));
  expect(container.querySelector(".sheet video")?.getAttribute("src")).toBe(
    COMMERCIAL_READY.videoUrl,
  );
});
