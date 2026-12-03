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

  await act(async () => more?.click());
  expect(wednesday.querySelectorAll(".week-post")).toHaveLength(6);
  expect(wednesday.querySelector(".week-more")).toBeNull();
  expect(
    wednesday.querySelector(".week-date")?.getAttribute("aria-expanded"),
  ).toBe("true");
  // The phone shows the day picked, today until then.
  expect(wednesday.hasAttribute("data-shown")).toBe(true);
  expect(
    container.querySelector(".week-today")?.hasAttribute("data-shown"),
  ).toBe(false);
});

it("opens a post of the week on the Calendar in one tap", async () => {
  await act(async () => root.render(<FixtureApp view="today" />));
  const post = container.querySelector<HTMLButtonElement>(
    ".week-today .week-post",
  );
  expect(post).not.toBeNull();
  await act(async () => post?.click());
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
  expect(monthCard?.textContent).toContain(
    "Planning your month, topic by topic",
  );
  expect(monthCard?.textContent).toContain("At least 196 posts");
  expect(monthCard?.textContent).toContain("Plan");
  expect(monthCard?.textContent).toContain("Write");
  expect(monthCard?.textContent).toContain("Visuals");
  expect(monthCard?.textContent).toContain("Schedule");
  const planBar = monthCard?.querySelector('[role="progressbar"]');
  expect(planBar).not.toBeNull();
  expect(planBar?.hasAttribute("aria-valuenow")).toBe(false);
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

  // 2. Writing / media / scheduling stages show determinate progress, stepper, and MonthBar once entries exist.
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
      count: "0 of 10 ready",
      hasVisuals: true,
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
      count: "4 of 10 ready",
      hasVisuals: true,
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
      count: "6 of 10 ready",
      hasVisuals: false,
    },
  ];
  for (const stageCase of stages) {
    const partialEntry = {
      ...cmoStrategy.calendar[0]!,
      id: `p-${stageCase.name}`,
      date: "2026-11-11",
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
    expect(liveCard?.textContent).toContain(stageCase.title);
    expect(liveCard?.textContent).toContain(stageCase.count);
    expect(
      liveCard
        ?.querySelector('[role="progressbar"]')
        ?.getAttribute("aria-valuenow"),
    ).toBeTruthy();
    expect(liveCard?.textContent?.includes("Visuals")).toBe(
      stageCase.hasVisuals,
    );
    expect(liveCard?.querySelector(".month")).not.toBeNull();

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
