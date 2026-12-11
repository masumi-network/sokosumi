// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { cmoJargonIn } from "@sokosumi/utils";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { FixtureApp } from "../../app/design-system/app/fixture-app";
import { overview } from "../../app/design-system/app/fixtures";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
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
  // Needs you precedes Comments so urgent owner actions appear before scrolling comments.
  expect(sections).toEqual([
    "This month",
    "This week",
    "Needs you",
    "Every day on autopilot",
    "More channels planned",
    "Comments",
  ]);
  const needs = [...container.querySelectorAll(".needs-row b")].map(
    (row) => row.textContent,
  );
  const waiting = overview.drafts.filter(
    (draft) => draft.status === "NEEDS_APPROVAL",
  ).length;
  expect(needs).toContain(
    waiting === 1
      ? "1 post waits for your OK"
      : `${waiting} posts wait for your OK`,
  );
  expect(container.querySelector(".nav a.active")?.textContent).toBe(
    `Today${needs.length}`,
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
  const wednesday = [...container.querySelectorAll(".week-day")][2];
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
  await act(async () => root.render(<FixtureApp view="chat" state="quiet" />));
  expect(container.querySelector(".cuso-says")?.textContent).toContain(
    "I'm listening",
  );
});

it("shows what Cuso answered, and what he left for the owner", async () => {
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
  // A post on its own network opens there, never inside Sokosumi.
  const link = container.querySelector<HTMLAnchorElement>(".cmts-row a");
  expect(link?.href).toBe("https://x.com/acme/status/1");
  expect(link?.target).toBe("_blank");
});

it("offers Ask Cuso what worked on Results and prefills Chat", async () => {
  await act(async () => root.render(<FixtureApp view="results" />));
  const askWorked = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === "Ask Cuso what worked",
  );
  expect(askWorked).toBeDefined();
  expect(askWorked?.classList.contains("button-secondary")).toBe(true);

  await act(async () => askWorked?.click());

  expect(container.querySelector(".nav a.active")?.textContent).toBe("Chat");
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
      floor: { promised: 896, made: 0 },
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
  expect(planning?.textContent).toContain("at least 196 posts");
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
  expect(open).toHaveBeenCalledWith("settings");
});
