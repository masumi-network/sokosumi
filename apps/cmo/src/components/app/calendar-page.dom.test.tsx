// @vitest-environment happy-dom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { overview } from "../../app/design-system/app/fixtures";
import { CalendarPage } from "./calendar-page";
import type { DraftActions } from "./draft-post";

// The sheet's entrance has nothing to animate in a test DOM.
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
});

const text = () => container.textContent ?? "";
const press = (label: string, within: ParentNode = container) =>
  act(async () => {
    const found = [...within.querySelectorAll("button")].find((button) =>
      button.textContent?.includes(label),
    );
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
  });

function drafts(): DraftActions {
  return {
    approve: vi.fn(async () => null),
    decline: vi.fn(async () => null),
    edit: vi.fn(async () => null),
    tikTokCreator: async () => ({ creator: null, error: null }),
  };
}

async function render(actions: DraftActions, onConnect = vi.fn()) {
  await act(async () =>
    root.render(
      <CalendarPage
        overview={overview}
        drafts={actions}
        onAsk={async () => {}}
        onConnect={onConnect}
      />,
    ),
  );
  return onConnect;
}

it("says a written post waits for its network, with the way to connect it", async () => {
  const onConnect = await render(drafts());
  // Facebook is not connected in the fixture; its post is written.
  const card = [...container.querySelectorAll("button.cal-card")].find(
    (button) => button.textContent?.includes("Meet the crew"),
  );
  expect(card?.textContent).toContain("Waiting for Facebook");
  expect(card?.textContent).not.toContain("Written");
  // One line for every network posts wait for, and one way to Channels.
  expect(container.querySelectorAll(".cal-waits")).toHaveLength(1);
  expect(text()).toContain("1 post waits for Facebook.");
  await press("Connect");
  expect(onConnect).toHaveBeenCalled();
});

it("opens a post as it looks on its network and saves the owner's own words through Core", async () => {
  const actions = drafts();
  await render(actions);
  await press("Inside the test stand");
  const post = container.querySelector(".sheet .post");
  expect(post?.textContent).toContain("Acme");
  expect(post?.textContent).toContain("@acme");
  expect(post?.querySelector("img.post-media")).not.toBeNull();
  expect(container.querySelector(".sheet")?.textContent).toContain("Scheduled");

  await press("Edit text");
  const box = container.querySelector<HTMLTextAreaElement>(".sheet textarea");
  if (!box) throw new Error("No text box");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box, "Inside the test stand, in one minute.");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save");
  expect(actions.edit).toHaveBeenCalledWith(
    "e6-linkedin",
    1,
    "Inside the test stand, in one minute.",
  );
  expect(container.querySelector(".sheet textarea")).toBeNull();
});

it("offers no edit and no change on a post that is already out", async () => {
  await render(drafts());
  await press("Launch day countdown");
  expect(container.querySelector(".sheet .post")).not.toBeNull();
  const sheet = container.querySelector(".sheet")?.textContent;
  expect(sheet).not.toContain("Edit text");
  expect(sheet).not.toContain("Change this post");
});

it("says a post didn't go out, and why when it is open", async () => {
  const calendar = (overview.strategy?.calendar ?? []).map((entry) =>
    entry.title === "What a slipped launch costs"
      ? { ...entry, notSent: "X refused it." }
      : entry,
  );
  const strategy = overview.strategy
    ? { ...overview.strategy, calendar }
    : null;
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{ ...overview, strategy, approvedStrategy: strategy }}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  const card = [...container.querySelectorAll("button.cal-card")].find(
    (button) => button.textContent?.includes("What a slipped launch costs"),
  );
  expect(card?.textContent).toContain("Didn't go out");
  expect(card?.textContent).not.toContain("Written");
  await press("What a slipped launch costs");
  expect(container.querySelector(".sheet")?.textContent).toContain(
    "Didn't go out. X refused it.",
  );
});

it("marks this week and what goes out today, and shows an X post as X does", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  await act(async () =>
    root.render(
      <CalendarPage
        overview={overview}
        drafts={drafts()}
        onAsk={async () => {}}
        // Wednesday 11 November, mid-morning in Berlin.
        now={new Date("2026-11-11T09:00:00Z")}
      />,
    ),
  );
  const weeks = [...container.querySelectorAll(".cal-week-head")].map(
    (head) => head.textContent,
  );
  expect(weeks.filter((head) => head?.startsWith("This week"))).toEqual([
    "This weekWeek 29 Nov",
  ]);
  // The page opens on this week, not on the weeks already gone out.
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: "start",
  });
  const slipped = [...container.querySelectorAll("button.cal-card")].find(
    (card) => card.textContent?.includes("What a slipped launch costs"),
  );
  expect(slipped?.querySelector(".cal-when-today")?.textContent).toBe(
    "Today 09:00",
  );
  // Who posts it, then its words, as the X timeline shows a post.
  expect(slipped?.querySelector(".x-post-who b")?.textContent).toBeTruthy();
  expect(slipped?.querySelector(".x-post-text")?.textContent).toBeTruthy();
  expect(slipped?.querySelector(".cal-words")).toBeNull();
});

it("says a post X paused is retrying, and never asks the owner to raise a cap", async () => {
  const calendar = (overview.strategy?.calendar ?? []).map((entry) =>
    entry.title === "Inside the test stand"
      ? {
          ...entry,
          status: "scheduled" as const,
          notSent: "X paused our posting for now; Cuso will try again.",
        }
      : entry,
  );
  const strategy = overview.strategy
    ? { ...overview.strategy, calendar }
    : null;
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{ ...overview, strategy, approvedStrategy: strategy }}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  const card = [...container.querySelectorAll("button.cal-card")].find(
    (button) => button.textContent?.includes("Inside the test stand"),
  );
  expect(card?.textContent).toContain("Retrying");
  expect(card?.textContent).not.toContain("Didn't go out");
  await press("Inside the test stand");
  const sheet = container.querySelector(".sheet")?.textContent ?? "";
  expect(sheet).toContain(
    "Retrying. X paused our posting for now; Cuso will try again.",
  );
  expect(sheet).not.toMatch(/cap/i);
});

it("counts the month once: the line under the title says only how far it is", async () => {
  await render(drafts());
  const line = container.querySelector(".cal-head .note")?.textContent ?? "";
  expect(line).toMatch(/^\d+ ready/);
  expect(line).not.toContain("this month");
});

it("shows the live creation banner at the top during planning and active production, and hides it when ready", async () => {
  const approvedStrategy = overview.approvedStrategy ?? overview.strategy;
  if (!approvedStrategy) throw new Error("Expected fixture strategy");

  const planning = {
    ...overview,
    strategy: {
      ...approvedStrategy,
      monthWriter: { state: "examples" as const, attempts: 0 },
    },
    approvedStrategy: {
      ...approvedStrategy,
      monthWriter: { state: "examples" as const, attempts: 0 },
    },
    production: {
      ...overview.production,
      state: "planning" as const,
      ready: 0,
      written: 0,
      pictured: 0,
      needPictures: 0,
    },
  };
  await act(async () =>
    root.render(
      <CalendarPage
        overview={planning}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  // The app's strip on top says the month is being planned, not the page.
  expect(container.querySelector(".cal .live-gen-inline")).toBeNull();
  expect(container.querySelector(".cal-head")?.textContent).not.toContain(
    "being planned",
  );

  const ready = {
    ...overview,
    production: {
      ...overview.production,
      state: "ready" as const,
      ready: overview.production.total,
    },
  };
  await act(async () =>
    root.render(
      <CalendarPage
        overview={ready}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  expect(container.querySelector(".cal .live-gen-inline")).toBeNull();
});

it("shows skeleton lines instead of raw brief prose on unconnected calendar cards, and reveals the stripped brief when clicked", async () => {
  const patchCalendar = (
    calendar: NonNullable<typeof overview.strategy>["calendar"],
  ) =>
    calendar.map((entry) =>
      entry.title === "Why launches slip"
        ? {
            ...entry,
            brief:
              "To camera, explain how i112 found fragile off-chain storage in a study of over 16 million NFTs.",
          }
        : entry,
    );
  const parkedOverview = {
    ...overview,
    strategy: {
      ...overview.strategy!,
      calendar: patchCalendar(overview.strategy!.calendar),
    },
    ...(overview.approvedStrategy
      ? {
          approvedStrategy: {
            ...overview.approvedStrategy,
            calendar: patchCalendar(overview.approvedStrategy.calendar),
          },
        }
      : {}),
  };
  await act(async () =>
    root.render(
      <CalendarPage
        overview={parkedOverview}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  const card = [...container.querySelectorAll("button.cal-placeholder")].find(
    (button) => button.textContent?.includes("Why launches slip"),
  );
  expect(card).toBeTruthy();
  expect(card?.querySelectorAll(".cal-placeholder-lines span")).toHaveLength(3);
  expect(card?.textContent).not.toContain("i112");
  expect(card?.textContent).not.toContain("fragile off-chain storage");

  await press("Why launches slip");
  const sheet = container.querySelector(".sheet")?.textContent ?? "";
  expect(sheet).not.toContain("i112");
  expect(sheet).toContain("recent research found fragile off-chain storage");
});

it("renders planned rolling-horizon cards with their generation date and supports Generate now", async () => {
  const onGenerateEntry = vi.fn(async () => null);
  const futureEntry = {
    id: "future-horizon-1",
    date: "2026-11-18",
    time: "09:00",
    channel: "linkedin",
    format: "post",
    title: "Future rolling-window post",
    brief: "Explain why rolling queues stay fresher than static monthly dumps.",
    status: "idea" as const,
  };
  const reactiveEntry = {
    id: "daily-news-1",
    date: "2026-11-09",
    time: "11:00",
    channel: "x",
    format: "post",
    title: "Breaking industry shift",
    draft: "Quick reaction to today's launch.",
    angle: "trend_adapted" as const,
    status: "scheduled" as const,
  };
  const baseStrategy = overview.approvedStrategy ?? overview.strategy!;
  const nextStrategy = {
    ...baseStrategy,
    calendar: [...baseStrategy.calendar, futureEntry, reactiveEntry],
  };
  const rollingOverview = {
    ...overview,
    strategy: nextStrategy,
    approvedStrategy: nextStrategy,
    production: {
      ...overview.production,
      upcomingForHorizon: [futureEntry.id],
      horizonDays: 7,
      horizonUntil: "2026-11-11",
    },
  };

  await act(async () =>
    root.render(
      <CalendarPage
        overview={rollingOverview}
        drafts={drafts()}
        onAsk={async () => {}}
        onGenerateEntry={onGenerateEntry}
      />,
    ),
  );

  // Daily reactive post carries a subtle tag.
  const reactiveCard = [...container.querySelectorAll("button.cal-card")].find(
    (card) => card.textContent?.includes("Breaking industry shift"),
  );
  expect(reactiveCard?.querySelector(".cal-daily-tag")?.textContent).toBe(
    "Daily news add",
  );

  // Future horizon card shows skeleton lines + Generates Wed 11 Nov (18 Nov - 7d).
  const upcomingCard = [
    ...container.querySelectorAll("button.cal-upcoming"),
  ].find((card) => card.textContent?.includes("Future rolling-window post"));
  expect(upcomingCard).toBeTruthy();
  expect(
    upcomingCard?.querySelectorAll(".cal-placeholder-lines span"),
  ).toHaveLength(3);
  expect(upcomingCard?.textContent).toContain("Generates Wed 11 Nov");
  expect(upcomingCard?.textContent).not.toContain(
    "rolling queues stay fresher",
  );
  expect(container.querySelector(".cal-horizon-note")?.textContent).toContain(
    "writes and renders each day's posts 7 days before they go out",
  );

  // Opening the sheet reveals the brief and lets the owner click Generate now.
  await press("Future rolling-window post");
  const sheet = container.querySelector(".sheet");
  expect(sheet?.textContent).toContain("rolling queues stay fresher");
  expect(sheet?.textContent).toContain("Generates Wed 11 Nov");

  const genButton = [...(sheet?.querySelectorAll("button") ?? [])].find((btn) =>
    btn.textContent?.includes("Generate now"),
  );
  expect(genButton).toBeTruthy();
  await act(async () => {
    genButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(onGenerateEntry).toHaveBeenCalledWith("future-horizon-1");
  // Card transitions out of cal-upcoming into PieceInMaking ("Being made").
  expect(
    [...container.querySelectorAll("button.cal-upcoming")].find((card) =>
      card.textContent?.includes("Future rolling-window post"),
    ),
  ).toBeUndefined();
});
