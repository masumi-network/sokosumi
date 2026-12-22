// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { cmoJargonIn } from "@sokosumi/utils";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  FixtureApp,
  fixtureActions,
} from "../../app/design-system/app/fixture-app";
import { overview } from "../../app/design-system/app/fixtures";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { CmoApp } from "./cmo-app";
import { CommentsList } from "./today-comments";
import { TodayPage } from "./today-page";
import { preloadViewsInTurn } from "./view-chunks";

// The app's pages load on their own chunks; here they are in before the first
// render, and warm, so a press opens its page in the same pass.
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

// The Calendar's sheet has nothing to animate in a test DOM.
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
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Monday in the fixture month, mid-morning in Berlin.
  vi.setSystemTime(new Date("2026-11-09T08:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("opens on Today: the greeting, the month, the week, what needs the owner before comments", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  expect(container.querySelector("h1")?.textContent).toBe(
    "Good morning, Francis.",
  );
  const sections = [...container.querySelectorAll(".today h2")].map(
    (head) => head.textContent,
  );
  // This week leads above the fold; Needs you merges unconnected channels and precedes Comments.
  expect(sections).toEqual([
    "This week",
    "Needs you",
    "This month",
    "Every day on autopilot",
    "Comments",
  ]);
  expect(container.textContent).not.toContain("More channels planned");
  expect(container.querySelectorAll(".today-autopilot-tile")).toHaveLength(4);
  const needs = [...container.querySelectorAll(".needs-row b")].map(
    (row) => row.textContent,
  );
  const waiting = overview.drafts.filter(
    (draft) => draft.status === "NEEDS_APPROVAL" && !draft.heldForReview,
  ).length;
  expect(needs).toContain(
    waiting === 1 ? "1 post needs approval" : `${waiting} posts need approval`,
  );
  expect(
    container.querySelectorAll(".needs-channel-row").length,
  ).toBeGreaterThan(0);
  const needsBadge = container.querySelector(
    ".today-needs .count",
  )?.textContent;
  expect(container.querySelector(".nav a.active")?.textContent).toBe(
    `Today${needsBadge}`,
  );
  // One primary action on the page.
  expect(
    container.querySelectorAll(
      ".today .button:not(.button-secondary):not(.button-ghost)",
    ),
  ).toHaveLength(1);
  const today = container.querySelector(".week-today");
  expect(today?.textContent).toContain("9");
  expect(today?.textContent).toContain("Today");
  // The chat has its own tab; Today asks nothing of its own.
  expect(container.textContent).not.toContain("Ask Cuso anything");
});

it("keeps a full week short: per network counts, three posts a day, the rest on tap", async () => {
  await act(async () => root.render(<FixtureApp view="today" state="busy" />));
  const wednesday = [...container.querySelectorAll(".week-day")].find((day) =>
    day.querySelector(".week-date")?.textContent?.includes("11"),
  );
  if (!wednesday) throw new Error("no Wednesday");
  // Six posts on Wednesday 11: X twice, the other four networks once.
  expect(
    [...wednesday.querySelectorAll(".week-net")].map((chip) =>
      chip.getAttribute("aria-label"),
    ),
  ).toEqual([
    "X: 2",
    "LinkedIn: 1",
    "Instagram: 1",
    "Facebook: 1",
    "YouTube: 1",
  ]);
  expect(wednesday.querySelectorAll(".week-post")).toHaveLength(3);
  const more = wednesday.querySelector<HTMLButtonElement>(".week-more");
  expect(more?.querySelector(".more-wide")?.textContent).toBe("+3 more");
  // A short window shows two and counts the rest from there.
  expect(more?.querySelector(".more-short")?.textContent).toBe("+4 more");
  // Every day shows at most three.
  for (const day of container.querySelectorAll(".week-day")) {
    expect(day.querySelectorAll(".week-post").length).toBeLessThanOrEqual(3);
  }

  const panel = container.querySelector(".week-panel");
  // Today stands open from the start.
  expect(panel?.hasAttribute("data-picked")).toBe(true);
  expect(
    container
      .querySelector(".week-today .week-date")
      ?.getAttribute("aria-expanded"),
  ).toBe("true");

  await act(async () => more?.click());
  // The day opens in the panel under the week; its column keeps three.
  expect(wednesday.querySelectorAll(".week-post")).toHaveLength(3);
  expect(wednesday.querySelector(".week-more")).toBeNull();
  expect(panel?.hasAttribute("data-picked")).toBe(true);
  expect(panel?.querySelectorAll(".week-post")).toHaveLength(6);
  const date = wednesday.querySelector<HTMLButtonElement>(".week-date");
  expect(date?.getAttribute("aria-expanded")).toBe("true");
  expect(date?.getAttribute("aria-controls")).toBe(panel?.id);
  // The phone shows the day picked, today until then.
  expect(wednesday.hasAttribute("data-shown")).toBe(true);
  expect(
    container.querySelector(".week-today")?.hasAttribute("data-shown"),
  ).toBe(false);

  await act(async () =>
    panel
      ?.querySelector<HTMLButtonElement>('[aria-label="Close day"]')
      ?.click(),
  );
  expect(panel?.hasAttribute("data-picked")).toBe(false);
  expect(date?.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(date);
});

it("previews a post of the week on Today, and hands it on to the Calendar", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  const post = container.querySelector<HTMLButtonElement>(
    ".week-today .week-post",
  );
  expect(post).not.toBeNull();
  await act(async () => post?.click());
  // The sheet opens over Today; the page stays.
  expect(container.querySelector(".nav a.active")?.textContent).toContain(
    "Today",
  );
  const sheet = container.querySelector("[role=dialog]");
  expect(sheet).not.toBeNull();
  const onward = sheet?.querySelector<HTMLButtonElement>(
    '[aria-label="Open in Calendar"]',
  );
  await act(async () => onward?.click());
  expect(container.querySelector(".nav a.active")?.textContent).toBe(
    "Calendar",
  );
  expect(container.querySelector("[role=dialog]")).not.toBeNull();
});

it("keeps a week without posts short and says nothing needs the owner", async () => {
  await act(async () => root.render(<FixtureApp view="today" state="quiet" />));
  expect(container.querySelector(".today-week-empty")).not.toBeNull();
  expect(container.querySelector(".today-week")).toBeNull();
  expect(container.querySelector(".today-needs")).toBeNull();
});

it("speaks about each page while nothing needs the owner", async () => {
  await act(async () =>
    root.render(<FixtureApp view="competitors" state="quiet" />),
  );
  expect(container.querySelector(".cuso-says")?.textContent).toContain(
    "I check them every week",
  );
});

it("shows what Cuso answered, and what he left for the owner, with a full thread dialog", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  const rows = [...container.querySelectorAll(".cmts-row")].map((row) =>
    row.textContent?.replace(/\s+/g, " ").trim(),
  );
  expect(rows[0]).toContain("@wutzebaer1 on X: +1, metadata");
  expect(rows[0]).toContain("Cuso: Agreed.");
  expect(rows[1]).toContain("Left for you: Billing question: charged twice");
  expect(container.querySelector(".today-cmts .note")?.textContent).toBe(
    "2 answered in 3 days",
  );

  // Clicking View opens the centered comment-thread dialog with untruncated copy and direct links.
  const viewButtons =
    container.querySelectorAll<HTMLButtonElement>(".cmts-row button");
  expect(viewButtons).toHaveLength(3);
  await act(async () => viewButtons[0]?.click());

  const dialog =
    container.querySelector<HTMLDialogElement>("dialog.cmt-dialog");
  expect(dialog).not.toBeNull();
  expect(dialog?.textContent).toContain(
    "Metadata validation runs automatically before every mint.",
  );
  expect(dialog?.textContent).toContain(
    "+1, metadata is where it usually goes wrong for first-time drops.",
  );
  expect(dialog?.textContent).toContain(
    "Agreed. The Studio checks your metadata before the mint, so a typo never reaches the chain.",
  );
  const links = [...(dialog?.querySelectorAll<HTMLAnchorElement>("a") ?? [])];
  expect(
    links.map((anchor) => [
      anchor.textContent?.trim(),
      anchor.href,
      anchor.target,
    ]),
  ).toEqual([
    ["Open post", "https://x.com/acme/status/1", "_blank"],
    [
      "Open comment on X",
      "https://x.com/i/web/status/1900111222333444555",
      "_blank",
    ],
    [
      "Open reply on X",
      "https://x.com/i/web/status/1900111222333444999",
      "_blank",
    ],
  ]);

  // Close dismisses the dialog cleanly.
  await act(async () =>
    dialog?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
  );
  expect(container.querySelector("dialog.cmt-dialog")).toBeNull();

  // Owner-handed comments without a postUrl also open in the dialog showing the Left for you note.
  await act(async () => viewButtons[1]?.click());
  const ownerDialog =
    container.querySelector<HTMLDialogElement>("dialog.cmt-dialog");
  expect(ownerDialog?.textContent).toContain(
    "We were charged twice this month. Who can help?",
  );
  expect(ownerDialog?.textContent).toContain("Left for you");
  expect(ownerDialog?.textContent).toContain("Billing question: charged twice");
  expect(ownerDialog?.querySelectorAll("a")).toHaveLength(0);
  await act(async () =>
    ownerDialog
      ?.querySelector<HTMLButtonElement>('[aria-label="Close"]')
      ?.click(),
  );

  // When a replied comment only has postUrl (no replyUrl/commentUrl), never duplicate postUrl as "Open reply".
  await act(async () => viewButtons[2]?.click());
  const postOnlyDialog =
    container.querySelector<HTMLDialogElement>("dialog.cmt-dialog");
  const postOnlyLinks = [
    ...(postOnlyDialog?.querySelectorAll<HTMLAnchorElement>("a") ?? []),
  ];
  expect(
    postOnlyLinks.map((anchor) => [anchor.textContent?.trim(), anchor.href]),
  ).toEqual([["Open post", "https://instagram.com/p/1"]]);

  // When commentUrl exists without replyUrl, label it "Open comment on <channel>" rather than "Open reply".
  await act(async () =>
    root.render(
      <CommentsList
        comments={[
          {
            id: "cmt-no-reply-url",
            network: "x",
            status: "replied",
            author: "@alex",
            text: "Does it support CSV export?",
            reply: "Yes, exports are one click from Results.",
            note: null,
            handledAt: "2026-11-22T09:00:00.000Z",
            postUrl: "https://x.com/acme/status/10",
            commentUrl: "https://x.com/i/web/status/1900999888777666555",
            replyUrl: null,
            postText: "Weekly analytics update.",
          },
        ]}
      />,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".cmts-row button")?.click(),
  );
  const commentOnlyLinks = [
    ...(container
      .querySelector<HTMLDialogElement>("dialog.cmt-dialog")
      ?.querySelectorAll<HTMLAnchorElement>("a") ?? []),
  ];
  expect(
    commentOnlyLinks.map((anchor) => [anchor.textContent?.trim(), anchor.href]),
  ).toEqual([
    ["Open post", "https://x.com/acme/status/10"],
    ["Open comment on X", "https://x.com/i/web/status/1900999888777666555"],
    ["Open comment on X", "https://x.com/i/web/status/1900999888777666555"],
  ]);
});

it("offers Ask Cuso what worked on Results and prefills Chat", async () => {
  await act(async () => root.render(<FixtureApp view="results" />));
  const askWorked = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === "Ask Cuso what worked",
  );
  expect(askWorked).toBeDefined();
  expect(askWorked?.classList.contains("button-secondary")).toBe(true);

  await act(async () => askWorked?.click());

  // The chat opens over Results; the page stays.
  expect(container.querySelector(".chat-dock[open]")).not.toBeNull();
  expect(container.querySelector(".nav a.active")?.textContent).toBe("Results");
  const textarea = container.querySelector<HTMLTextAreaElement>(
    "form.composer textarea",
  );
  expect(textarea?.value).toContain("what worked best in my results");
  expect(cmoJargonIn(textarea?.value ?? "")).toEqual([]);
});

it("shows the full live creation card inside This month and updates empty upcoming week days", async () => {
  const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));
  const now = new Date("2026-11-11T08:00:00Z"); // Wednesday: Mon 9, Tue 10 are past; Wed 11..Sun 15 are today/upcoming.
  const connected = {
    id: "c1",
    provider: "linkedin",
    handle: "acme",
    displayName: "Acme",
    status: "ACTIVE",
    personalProfile: false,
  };
  const emptyStrategy = { ...cmoStrategy, calendar: [] };

  // 1. Planning stage even when calendar entries are empty.
  const planningOverview = cmoOverview({
    ...approved,
    channels: [connected],
    strategy: {
      ...emptyStrategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    approvedStrategy: {
      ...emptyStrategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: {
      state: "planning",
      ready: 0,
      total: 0,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: { promised: 528, made: 0 },
    },
  });
  await act(async () =>
    root.render(
      <TodayPage
        overview={planningOverview}
        firstName="Patrick"
        open={() => {}}
        openEntry={() => {}}
        now={now}
      />,
    ),
  );
  const monthCard = container.querySelector(".today-month");
  expect(monthCard).not.toBeNull();
  const planning = monthCard?.querySelector(".month-status[role='status']");
  expect(planning?.textContent).toContain(
    "Planning your month, topic by topic",
  );
  expect(planning?.textContent).toContain("at least 128 posts");
  // One line says it: no stage steps and no second bar.
  expect(monthCard?.querySelector(".live-gen-stages")).toBeNull();
  expect(monthCard?.querySelector('[role="progressbar"]')).toBeNull();
  expect(monthCard?.querySelector(".month")).toBeNull();

  const weekStates = [...container.querySelectorAll(".week-day")].map(
    (day) => day.querySelector(".week-none")?.textContent,
  );
  expect(weekStates).toEqual([
    "Nothing",
    "Nothing",
    "Being planned",
    "Being planned",
    "Being planned",
    "Being planned",
    "Being planned",
  ]);

  // 2. Writing / media / scheduling stages show the month bar and one status line.
  const stages = [
    {
      name: "writing",
      prod: {
        state: "running" as const,
        ready: 0,
        total: 10,
        written: 4,
        pictured: 0,
        needPictures: 4,
      },
      title: "Writing your posts",
    },
    {
      name: "media",
      prod: {
        state: "running" as const,
        ready: 4,
        total: 10,
        written: 10,
        pictured: 2,
        needPictures: 4,
      },
      title: "Making visuals and videos",
    },
    {
      name: "scheduling",
      prod: {
        state: "running" as const,
        ready: 6,
        total: 10,
        written: 10,
        pictured: 0,
        needPictures: 0,
      },
      title: "Scheduling your posts",
    },
  ];
  for (const stageCase of stages) {
    const partialEntry = {
      ...cmoStrategy.calendar[0]!,
      id: `p-${stageCase.name}`,
      date: "2026-11-11",
      // Written, its video still being made.
      channel: "instagram",
      format: "talking_video",
    };
    const runningOverview = cmoOverview({
      ...approved,
      channels: [connected],
      strategy: { ...cmoStrategy, calendar: [partialEntry] },
      approvedStrategy: { ...cmoStrategy, calendar: [partialEntry] },
      production: {
        ...planningOverview.production,
        ...stageCase.prod,
      },
    });
    await act(async () =>
      root.render(
        <TodayPage
          overview={runningOverview}
          firstName="Patrick"
          open={() => {}}
          openEntry={() => {}}
          now={now}
        />,
      ),
    );
    const liveCard = container.querySelector(".today-month");
    expect(liveCard?.querySelector(".month-status")?.textContent).toContain(
      stageCase.title,
    );
    expect(liveCard?.querySelector('[role="progressbar"]')).toBeNull();
    // While the month is made, the bar counts the posts ready, not out.
    expect(liveCard?.querySelector(".month-lead")?.textContent).toMatch(
      /^\d+of 1 post ready$/,
    );
    expect(liveCard?.querySelector(".month-planned-live")).not.toBeNull();

    const emptyWeekLabels = [...container.querySelectorAll(".week-day")]
      .filter((day) => day.hasAttribute("data-empty"))
      .map((day) => day.querySelector(".week-none")?.textContent);
    expect(emptyWeekLabels).toEqual([
      "Nothing",
      "Nothing",
      "Generating…",
      "Generating…",
      "Generating…",
      "Generating…",
    ]);
  }
});

it("shows Next 7 days and Every day on autopilot details when future posts wait outside the rolling horizon", async () => {
  const now = new Date("2026-11-10T10:00:00Z");
  const open = vi.fn();
  const inWindow = {
    ...cmoStrategy.calendar[0]!,
    id: "in-window",
    date: "2026-11-12",
    status: "scheduled" as const,
  };
  const futureA = {
    ...cmoStrategy.calendar[0]!,
    id: "future-a",
    date: "2026-11-20",
    status: "idea" as const,
    draft: undefined,
  };
  const futureB = {
    ...cmoStrategy.calendar[0]!,
    id: "future-b",
    date: "2026-11-20",
    status: "idea" as const,
    draft: undefined,
  };
  const rollingOverview = cmoOverview({
    hiredAt: new Date("2026-11-01T08:00:00Z"),
    channels: [
      {
        id: "ch-x",
        provider: "x",
        status: "ACTIVE",
        handle: "@acme",
        displayName: "Acme",
        personalProfile: false,
      },
    ],
    strategy: { ...cmoStrategy, calendar: [inWindow, futureA, futureB] },
    approvedStrategy: {
      ...cmoStrategy,
      calendar: [inWindow, futureA, futureB],
    },
    production: {
      ...cmoOverview().production,
      state: "ready",
      ready: 1,
      total: 1,
      written: 1,
      upcomingForHorizon: ["future-a", "future-b"],
      horizonDays: 7,
      horizonUntil: "2026-11-17",
    },
  });

  await act(async () =>
    root.render(
      <TodayPage
        overview={rollingOverview}
        firstName="Patrick"
        open={open}
        openEntry={() => {}}
        now={now}
      />,
    ),
  );

  expect(container.querySelector("#today-month")?.textContent).toBe(
    "Next 7 days",
  );
  expect(container.querySelector(".month-upcoming-note")?.textContent).toBe(
    "2 more planned for this month, generated automatically 7 days ahead",
  );
  const autopilot = container.querySelector(".today-autopilot");
  expect(autopilot?.textContent).toContain("Every day on autopilot");
  expect(autopilot?.textContent).toContain("Rolling 7-day posts");
  expect(autopilot?.textContent).toContain("Timely news, trend & humor posts");
  expect(autopilot?.textContent).toContain("Comment replies");
  expect(autopilot?.textContent).toContain("Weekly review & tune-up");
  expect(autopilot?.textContent).toContain("Next batch generates Fri 13 Nov");
  expect(autopilot?.textContent).toContain("2 posts for 20 Nov");

  const routinesBtn = [...(autopilot?.querySelectorAll("button") ?? [])].find(
    (btn) => btn.textContent === "All routines",
  );
  expect(routinesBtn).toBeTruthy();
  await act(async () => {
    routinesBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(open).toHaveBeenCalledWith("settings", "cuso");
});

it("expands Comments on Today to load full history, filter by status and channel, load more, and collapse back to 4", async () => {
  const recent = Array.from({ length: 6 }, (_, index) => ({
    id: `recent-${index + 1}`,
    network: index % 2 === 0 ? "x" : "linkedin",
    status: (index === 1 ? "owner" : "replied") as "replied" | "owner",
    author: `User ${index + 1}`,
    text: `Recent comment ${index + 1}`,
    reply: index === 1 ? null : `Reply ${index + 1}`,
    note: index === 1 ? "Needs founder reply" : null,
    handledAt: `2026-11-0${9 - index}T08:00:00.000Z`,
    postUrl: `https://example.com/post/${index + 1}`,
  }));

  const page1 = [
    ...recent,
    {
      id: "older-7",
      network: "instagram",
      status: "replied" as const,
      author: "ig_fan",
      text: "Older Instagram question from last week",
      reply: "Happy to help!",
      note: null,
      handledAt: "2026-10-28T11:30:00.000Z",
      postUrl: "https://instagram.com/p/7",
    },
  ];
  const page2 = [
    {
      id: "older-8",
      network: "tiktok",
      status: "owner" as const,
      author: "tt_buyer",
      text: "Do you ship to Europe?",
      reply: null,
      note: "Shipping inquiry",
      handledAt: "2026-10-20T14:15:00.000Z",
      postUrl: "https://tiktok.com/@acme/video/8",
    },
  ];
  const allNetworks = ["instagram", "linkedin", "tiktok", "x"];

  const loadComments = vi.fn(
    async (options?: {
      limit?: number;
      cursor?: string;
      network?: string;
      status?: "replied" | "owner";
    }) => {
      const combined = [...page1, ...page2];
      if (!options?.network && !options?.status) {
        if (!options?.cursor) {
          return {
            data: {
              comments: page1,
              total: combined.length,
              hasMore: true,
              nextCursor:
                "2026-10-28T11:30:00.000Z_77777777-7777-4777-8777-777777777777",
              networks: allNetworks,
            },
            error: null,
          };
        }
        return {
          data: {
            comments: page2,
            total: combined.length,
            hasMore: false,
            nextCursor: null,
            networks: allNetworks,
          },
          error: null,
        };
      }
      const filtered = combined.filter(
        (item) =>
          (!options.network || item.network === options.network) &&
          (!options.status || item.status === options.status),
      );
      return {
        data: {
          comments: filtered,
          total: filtered.length,
          hasMore: false,
          nextCursor: null,
          networks: allNetworks,
        },
        error: null,
      };
    },
  );

  await act(async () =>
    root.render(
      <CommentsList
        comments={recent}
        commentsTotal={8}
        loadComments={loadComments}
      />,
    ),
  );

  // Collapsed: shows only the latest 4 comments.
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(4);
  expect(container.querySelector(".today-cmts .note")?.textContent).toBe(
    "5 answered in 3 days",
  );
  const expandBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "See all comments",
  );
  expect(expandBtn?.getAttribute("aria-expanded")).toBe("false");

  // Expand: fetches full history and renders page 1 with timestamps.
  await act(async () => expandBtn?.click());
  expect(loadComments).toHaveBeenCalledWith({ limit: 50 });
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(7);
  expect(container.querySelector(".today-cmts .note")?.textContent).toBe(
    "8 comments",
  );
  expect(container.querySelector(".cmts-row time")).not.toBeNull();
  expect(container.textContent).toContain("Older Instagram question");

  // Load more: requests page 2 with cursor and appends row 8.
  const loadMoreBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Load more",
  );
  expect(loadMoreBtn).toBeDefined();
  await act(async () => loadMoreBtn?.click());
  expect(loadComments).toHaveBeenLastCalledWith({
    limit: 50,
    cursor: "2026-10-28T11:30:00.000Z_77777777-7777-4777-8777-777777777777",
  });
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(8);
  expect(container.textContent).toContain("Do you ship to Europe?");

  // Filter by status: Left for you.
  const ownerChip = [
    ...container.querySelectorAll<HTMLButtonElement>(".cmts-filters .chip"),
  ].find((btn) => btn.textContent?.trim() === "Left for you");
  await act(async () => ownerChip?.click());
  expect(loadComments).toHaveBeenLastCalledWith({
    limit: 50,
    status: "owner",
  });
  expect(ownerChip?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(2);

  // Filter by channel: TikTok (combined with status=owner).
  const tiktokChip = [
    ...container.querySelectorAll<HTMLButtonElement>(".cmts-filters .chip"),
  ].find((btn) => btn.textContent?.trim() === "TikTok");
  loadComments.mockRejectedValueOnce(new Error("network"));
  await act(async () => tiktokChip?.click());
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(0);
  expect(container.textContent).not.toContain("0 comments");
  expect(container.textContent).not.toContain("No comments match");
  const retryFilter = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Try again",
  );
  expect(retryFilter).toBeDefined();
  await act(async () => retryFilter?.click());
  expect(loadComments).toHaveBeenLastCalledWith({
    limit: 50,
    status: "owner",
    network: "tiktok",
  });
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(1);
  expect(container.textContent).toContain("Shipping inquiry");

  // Collapse back to 4 rows.
  const collapseBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "Show less",
  );
  await act(async () => collapseBtn?.click());
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(4);
  expect(container.querySelector(".cmts-filters")).toBeNull();
});

it("still offers See all comments when no comments came in the last 3 days but older history exists", async () => {
  const loadComments = vi.fn(async () => ({
    data: {
      comments: [
        {
          id: "old-1",
          network: "youtube",
          status: "replied" as const,
          author: "Sam",
          text: "Great walkthrough!",
          reply: "Glad it helped!",
          note: null,
          handledAt: "2026-10-15T12:00:00.000Z",
          postUrl: "https://youtube.com/watch?v=1",
        },
      ],
      total: 1,
      hasMore: false,
      nextCursor: null,
      networks: ["youtube"],
    },
    error: null,
  }));

  await act(async () =>
    root.render(
      <CommentsList
        comments={[]}
        commentsTotal={1}
        loadComments={loadComments}
      />,
    ),
  );

  expect(container.querySelector(".today-cmts")).not.toBeNull();
  expect(container.querySelector(".today-cmts .note")?.textContent).toBe(
    "1 handled",
  );
  const expandBtn = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === "See all comments",
  );
  await act(async () => expandBtn?.click());
  expect(container.querySelectorAll(".cmts-row")).toHaveLength(1);
  expect(container.textContent).toContain("Great walkthrough!");
});

it.each([false, true])(
  "opens the copyable post from the publishing counts (connected X %s)",
  async (connected) => {
    const draft = {
      ...cmoStrategy.calendar[0]!,
      id: "sample",
      date: "2026-11-10",
      draft: "Copy this sample",
    };
    const plan = { ...cmoStrategy, calendar: [draft] };
    const data = cmoOverview({
      ...cmoStrategyVersion(new Date("2026-11-01")),
      strategy: plan,
      production: {
        ...overview.production,
        state: "ready",
        publishing: {
          needsApproval: 0,
          scheduled: connected ? 2 : 0,
          scheduledChannels: connected ? ["x"] : [],
          written: 1,
          waitingChannels: ["linkedin"],
          paused: 5,
          pausedChannels: ["instagram"],
          draftId: draft.id,
        },
      },
    });
    await act(async () =>
      root.render(
        <TodayPage
          overview={data}
          firstName="Alice"
          open={vi.fn()}
          openEntry={vi.fn()}
        />,
      ),
    );
    const summary = container.querySelector(".publishing")!;
    expect(summary.textContent).toContain(
      connected ? "2 scheduled" : "0 scheduled",
    );
    expect(summary.textContent).toContain("1 written");
    expect(summary.textContent).toContain("5 paused");
    expect(summary.textContent).toContain("LinkedIn");
    expect(summary.textContent).toContain("Connect channels");
    expect(summary.textContent).not.toContain("View draft");
  },
);

it("opens tomorrow's post or approves its exact revision in the Project's time zone", async () => {
  const openEntry = vi.fn();
  const approve = vi.fn(async () => null);
  const entry = {
    ...cmoStrategy.calendar[0]!,
    id: "a",
    socialPostId: "a",
    draft: "A better first demo.\nThe rest",
    date: "2026-11-10",
    delivery: {
      status: "NEEDS_APPROVAL" as const,
      connectionId: "li",
      scheduledAt: new Date("2026-11-09T23:30Z"),
    },
  };
  const scheduled = {
    ...entry,
    id: "b",
    socialPostId: "b",
    status: "scheduled" as const,
    draft: "A scheduled post",
    delivery: {
      ...entry.delivery,
      status: "SCHEDULED" as const,
      scheduledAt: new Date("2026-11-10T16:00Z"),
    },
  };
  const overview = cmoOverview({
    timeZone: "Europe/Berlin",
    channels: [
      {
        provider: "LinkedIn",
        status: "ACTIVE",
        id: "li",
        handle: null,
        displayName: null,
        personalProfile: true,
      },
    ],
    approvedStrategy: { ...cmoStrategy, calendar: [scheduled, entry] },
    postRevisions: { a: 7, b: 9 },
    media: [
      { kind: "image", entryId: "a", url: "https://example.com/demo.jpg" },
    ],
  });
  await act(async () =>
    root.render(
      <TodayPage
        overview={overview}
        firstName="Pat"
        open={() => {}}
        openEntry={openEntry}
        approve={approve}
      />,
    ),
  );
  // Compact summary by default (no full post list until expanded).
  expect(container.querySelectorAll(".tomorrow-row")).toHaveLength(0);
  expect(container.textContent).toContain("Going live tomorrow");
  expect(container.textContent).toContain("2 LinkedIn posts");
  expect(container.textContent).toContain("1 needs approval");

  const showButton = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Show",
  );
  expect(showButton).toBeDefined();
  await act(async () => showButton!.click());

  const rows = container.querySelectorAll(".tomorrow-row");
  expect(rows).toHaveLength(2);
  const row = rows[0]!;
  expect(row.textContent).toContain("LinkedIn");
  expect(row.textContent).toContain("12:30 AM");
  expect(row.textContent).toContain("A better first demo.");
  expect(row.textContent).toContain("Needs approval");
  expect(row.querySelector("img")?.src).toBe("https://example.com/demo.jpg");
  expect(rows[1]?.textContent).toContain("Scheduled");
  expect(rows[1]?.querySelectorAll("button")).toHaveLength(1);
  const buttons = row.querySelectorAll("button");
  await act(async () => buttons[0]!.click());
  expect(openEntry).toHaveBeenCalledWith("a");
  await act(async () => buttons[1]!.click());
  expect(approve).toHaveBeenCalledWith("a", 7);
});

it("counts a missing reply once across Today, both navigation badges and Cuso's pill until confirmed", async () => {
  const entry = {
    ...cmoStrategy.calendar[0]!,
    status: "published" as const,
    channel: "x",
    firstComment: "https://example.org/offer",
    date: "2026-11-09",
  };
  const account = (firstCommentStatus: "failed" | "sent") =>
    cmoOverview({
      ...cmoStrategyVersion(new Date("2026-11-01")),
      strategy: {
        ...cmoStrategy,
        calendar: [{ ...entry, firstCommentStatus }],
      },
      channels: [
        {
          id: "c1",
          provider: "x",
          handle: "acme",
          displayName: "Acme",
          status: "ACTIVE",
          personalProfile: false,
        },
      ],
      postRevisions: { a: 3 },
    });
  const failed = account("failed");
  const retryFirstComment = vi
    .fn()
    .mockResolvedValue({ overview: account("sent"), error: null });
  await act(async () =>
    root.render(
      <CmoApp
        overview={failed}
        messages={[]}
        name="Alice"
        email="alice@example.org"
        actions={{
          ...fixtureActions,
          loadApp: async () => ({ overview: failed, messages: [], work: [] }),
          retryFirstComment,
        }}
      />,
    ),
  );
  const counts = () =>
    [...container.querySelectorAll(".nav .count, .tab .count")].map(
      (el) => el.textContent,
    );
  expect(counts()).toEqual(["1", "1"]);
  expect(container.querySelector(".today-says")?.textContent).toContain(
    "One thing needs you",
  );
  expect(container.querySelector(".cuso-says")?.textContent).toBe(
    "One thing needs you",
  );
  expect(container.querySelector(".needs-row")).toBeNull();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(".comment-alert .button-primary")!
      .click(),
  );
  expect(retryFirstComment).toHaveBeenCalledWith("a", 3);
  expect(counts()).toEqual([]);
  expect(container.querySelector(".comment-alert")).toBeNull();
  expect(container.querySelector(".cuso-says")?.textContent).not.toContain(
    "needs you",
  );
});

it("retries only a failed live reply and asks the owner to check an unconfirmed comment", async () => {
  const retry = vi.fn().mockResolvedValue(null);
  const openEntry = vi.fn();
  const entry = {
    ...cmoStrategy.calendar[0]!,
    status: "published" as const,
    firstComment: "https://example.org/pricing",
    date: "2026-11-09",
  };
  const strategy = {
    ...cmoStrategy,
    calendar: [
      {
        ...entry,
        id: "x",
        channel: "x",
        firstCommentStatus: "failed" as const,
      },
      { ...entry, firstCommentStatus: "unknown" as const },
      { ...entry, id: "sent", firstCommentStatus: "sent" as const },
    ],
  };
  const render = async (viewerCanApprove: boolean) =>
    act(async () =>
      root.render(
        <TodayPage
          overview={cmoOverview({
            strategy,
            approvedStrategy: strategy,
            viewerCanApprove,
            postRevisions: { x: 4, a: 2 },
          })}
          firstName="Alice"
          open={() => {}}
          openEntry={openEntry}
          onRetryComment={retry}
          now={new Date()}
        />,
      ),
    );
  await render(true);
  expect(container.querySelectorAll(".comment-alert")).toHaveLength(2);
  expect(container.textContent).toContain("First comment unconfirmed");
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
  expect(button("Retry comment")).toBeUndefined();
  await act(async () => button("Retry reply")!.click());
  expect(retry).toHaveBeenCalledExactlyOnceWith("x", 4);
  await act(async () => button("View post")!.click());
  expect(openEntry).toHaveBeenCalledWith("x");
  await render(false);
  expect(button("Retry reply")).toBeUndefined();
});
