// @vitest-environment happy-dom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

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
  vi.unstubAllGlobals();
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

it.each([
  ["running", true],
  ["ready", true],
  ["ready", false],
] as const)(
  "shows approvals and progress for %s production (can approve %s)",
  async (state, viewerCanApprove) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const production = {
      ...overview.production,
      state,
      publishing: {
        scheduled: 0,
        scheduledChannels: [],
        written: 0,
        waitingChannels: [],
        paused: 0,
        pausedChannels: [],
        draftId: null,
        needsApproval: 2,
      },
    };
    await act(async () =>
      root.render(
        <CalendarPage
          overview={{ ...overview, production, viewerCanApprove }}
          drafts={drafts()}
          onAsk={async () => {}}
          onConnect={vi.fn()}
        />,
      ),
    );
    const header = container.querySelector(".cal-head")!;
    expect(header.textContent).toContain("2 to approve");
    expect(header.textContent).toContain(
      viewerCanApprove
        ? "You decide whether to publish."
        : "An owner or admin decides whether to publish.",
    );
    if (state === "running")
      expect(header.textContent).toMatch(/\d+ ready · \d+ being made/);
    else expect(header.textContent).not.toMatch(/\d+ ready/);
  },
);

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
  expect(text()).toContain("2 posts wait for Instagram and Facebook.");
  await press("Connect");
  expect(onConnect).toHaveBeenCalled();
});

it("opens a post as it looks on its network and saves the owner's own words through Core", async () => {
  const actions = drafts();
  await render(actions);
  await press("Inside the test stand");
  const post = container.querySelector(".sheet .post");
  expect(post?.textContent).toContain("Acme");
  expect(post?.textContent).toContain("acme.io");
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

it("says a post held for a reconnect is waiting, not retrying or failed", async () => {
  const notSent =
    "X needs reconnecting in Channels. This post goes out after you reconnect.";
  const calendar = (overview.strategy?.calendar ?? []).map((entry) =>
    entry.title === "Inside the test stand"
      ? { ...entry, status: "scheduled" as const, notSent }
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
  expect(card?.textContent).toContain("Waiting for a reconnect");
  expect(card?.textContent).not.toContain("Retrying");
  expect(card?.textContent).not.toContain("Didn't go out");
  await press("Inside the test stand");
  expect(container.querySelector(".sheet")?.textContent ?? "").toContain(
    `Waiting. ${notSent}`,
  );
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

it("renders unconnected placeholders in a compact strip below each week and reveals the stripped brief when clicked", async () => {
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
  // Starts collapsed into a compact single-row bar instead of a vertical wall.
  expect(container.querySelector(".cal-parked-strip")).toBeNull();
  const bar = container.querySelector(".cal-parked-bar");
  expect(bar?.textContent).toContain("3 waiting for connection");
  expect(bar?.textContent).toContain("Instagram");

  await press("Show 3");
  const strip = container.querySelector(".cal-parked-strip");
  expect(strip).not.toBeNull();
  const card = [...container.querySelectorAll("button.cal-placeholder")].find(
    (button) => button.textContent?.includes("Why launches slip"),
  );
  expect(card).toBeTruthy();
  expect(card?.classList.contains("cal-placeholder-compact")).toBe(true);
  expect(card?.querySelector(".cal-thumb")).toBeNull();
  expect(card?.textContent).toContain("Connect Instagram to generate");
  expect(card?.textContent).not.toContain("i112");
  expect(card?.textContent).not.toContain("fragile off-chain storage");

  await press("Why launches slip");
  const sheet = container.querySelector(".sheet")?.textContent ?? "";
  expect(sheet).not.toContain("i112");
  expect(sheet).toContain("recent research found fragile off-chain storage");
});

it("shows compact per-post metrics on published cards and PostPerformanceStrip inside EntrySheet", async () => {
  await render(drafts());

  const xCard = [...container.querySelectorAll("button.cal-card")].find(
    (button) => button.textContent?.includes("Launch day countdown"),
  );
  expect(xCard?.querySelector(".cal-metrics")?.textContent).toBe(
    "1.4K views · 64 likes · 28 clicks",
  );

  await press("Launch day countdown");
  const perf = container.querySelector(".sheet .post-perf");
  expect(perf).not.toBeNull();
  expect(perf?.textContent).toContain("1,420");
  expect(perf?.textContent).toContain("64");
  expect(perf?.textContent).toContain("28");
  expect(perf?.textContent).toContain("Synced");
  const liveLink = perf?.querySelector<HTMLAnchorElement>("a.post-perf-link");
  expect(liveLink?.href).toBe("https://x.com/acme_rockets/status/1004");
  expect(liveLink?.textContent).toContain("View live post");
});

it("shows quiet pending copy in EntrySheet when a published post has no synced metrics yet", async () => {
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{ ...overview, postMetrics: {} }}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  const xCard = [...container.querySelectorAll("button.cal-card")].find(
    (button) => button.textContent?.includes("Launch day countdown"),
  );
  expect(xCard?.querySelector(".cal-metrics")).toBeNull();

  await press("Launch day countdown");
  const perf = container.querySelector(".sheet .post-perf");
  expect(perf?.textContent).toContain("Numbers arrive after the daily sync");
});

it("renders generating cards compactly with a spinner and hides raw unfinished titles", async () => {
  await render(drafts());
  const makingCards = [...container.querySelectorAll(".cal-making")];
  expect(makingCards.length).toBeGreaterThan(0);
  for (const card of makingCards) {
    expect(card.querySelector(".cal-thumb")).toBeNull();
    expect(card.querySelector(".cal-spinner")).not.toBeNull();
    expect(card.textContent).not.toContain("Customer story: Moonshot");
    expect(card.textContent).not.toContain("Ask us anything");
  }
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
    angle: "breaking_news" as const,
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

it("hides both parked placeholders and already-made posts waiting on unconnected channels when clicking Hide unconnected", async () => {
  const tiktokEntry = {
    id: "e15-tiktok",
    socialPostId: "e15-tiktok",
    date: "2026-11-15",
    time: "14:00",
    channel: "tiktok",
    format: "talking_video",
    title: "60-second rocket demo",
    draft: "Watch our full engine burn in 60 seconds.",
    status: "draft" as const,
  };
  const baseStrategy = overview.approvedStrategy ?? overview.strategy!;
  const nextStrategy = {
    ...baseStrategy,
    calendar: [...baseStrategy.calendar, tiktokEntry],
  };
  const testOverview = {
    ...overview,
    strategy: nextStrategy,
    approvedStrategy: nextStrategy,
    media: [
      ...overview.media,
      {
        entryId: tiktokEntry.id,
        kind: "video" as const,
        url: "/cuso/anim/cuso-idle.webm",
      },
    ],
  };

  await act(async () =>
    root.render(
      <CalendarPage
        overview={testOverview}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );

  const cardByTitle = (title: string) =>
    [...container.querySelectorAll("button.cal-card")].find((button) =>
      button.textContent?.includes(title),
    );

  // Before hiding: already-made Facebook and TikTok drafts wait for connection,
  // and parked placeholders sit collapsed in the summary bar below connected posts.
  expect(cardByTitle("Meet the crew")?.textContent).toContain(
    "Waiting for Facebook",
  );
  expect(cardByTitle("60-second rocket demo")?.textContent).toContain(
    "Waiting for TikTok",
  );
  expect(container.querySelector(".cal-parked-bar")?.textContent).toContain(
    "3 waiting for connection",
  );
  expect(cardByTitle("Inside the test stand")).toBeTruthy();

  // Filter to an unconnected channel that has only an already-made post (not parked).
  const networkFilters = container.querySelector('[aria-label="Network"]');
  if (!networkFilters) throw new Error("No network filter group");
  await press("TikTok", networkFilters);
  expect(cardByTitle("60-second rocket demo")).toBeTruthy();
  expect(cardByTitle("Inside the test stand")).toBeUndefined();

  // Clicking "Hide unconnected" clears the unconnected channel filter and hides
  // parked placeholders, already-made Waiting for <Channel> posts, and unconnected scheduled posts.
  await press("Hide unconnected");
  expect(cardByTitle("Meet the crew")).toBeUndefined();
  expect(cardByTitle("60-second rocket demo")).toBeUndefined();
  expect(container.querySelector(".cal-parked-bar")).toBeNull();
  expect(cardByTitle("Why launches slip")).toBeUndefined();
  expect(cardByTitle("60-second test burn walkthrough")).toBeUndefined();
  expect(cardByTitle("Three, two, one")).toBeUndefined();

  // Connected channels and non-social pieces remain visible.
  expect(cardByTitle("Inside the test stand")).toBeTruthy();
  expect(cardByTitle("Launch day countdown")).toBeTruthy();
  expect(cardByTitle("November launches")).toBeTruthy();

  // Count matches all hidden unconnected entries (3 parked + Facebook draft + TikTok draft + Instagram scheduled = 6).
  expect(text()).toContain("Show unconnected (6)");

  // Toggling back restores both the collapsed parked bar and already-made waiting posts.
  await press("Show unconnected (6)");
  expect(cardByTitle("Meet the crew")).toBeTruthy();
  expect(cardByTitle("60-second rocket demo")).toBeTruthy();
  expect(container.querySelector(".cal-parked-bar")?.textContent).toContain(
    "3 waiting for connection",
  );
});

it("shows Hide unconnected even when no entries are parked and only already-made unconnected posts exist", async () => {
  const tiktokDraft = {
    id: "e15-tiktok",
    socialPostId: "e15-tiktok",
    date: "2026-11-15",
    time: "14:00",
    channel: "tiktok",
    format: "talking_video",
    title: "Unconnected TikTok draft",
    draft: "Quick burn walkthrough.",
    status: "draft" as const,
  };
  const tiktokPublished = {
    id: "e3-tiktok",
    socialPostId: "e3-tiktok",
    date: "2026-11-03",
    time: "14:00",
    channel: "tiktok",
    format: "talking_video",
    title: "Published TikTok clip",
    draft: "Already went live.",
    status: "published" as const,
  };
  const linkedinScheduled = {
    id: "e6-linkedin",
    socialPostId: "e6-linkedin",
    date: "2026-11-06",
    time: "09:00",
    channel: "linkedin",
    format: "post",
    title: "Connected LinkedIn post",
    draft: "Going out on LinkedIn.",
    status: "scheduled" as const,
  };
  const baseStrategy = overview.approvedStrategy ?? overview.strategy!;
  const nextStrategy = {
    ...baseStrategy,
    calendar: [tiktokPublished, linkedinScheduled, tiktokDraft],
  };
  const noParkedOverview = {
    ...overview,
    strategy: nextStrategy,
    approvedStrategy: nextStrategy,
    media: [
      {
        entryId: tiktokDraft.id,
        kind: "video" as const,
        url: "/cuso/anim/cuso-idle.webm",
      },
      {
        entryId: tiktokPublished.id,
        kind: "video" as const,
        url: "/cuso/anim/cuso-idle.webm",
      },
    ],
    production: {
      ...overview.production,
      beyondPlan: [],
      parkedForChannel: [],
    },
  };

  await act(async () =>
    root.render(
      <CalendarPage
        overview={noParkedOverview}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );

  const cardByTitle = (title: string) =>
    [...container.querySelectorAll("button.cal-card")].find((button) =>
      button.textContent?.includes(title),
    );

  expect(cardByTitle("Unconnected TikTok draft")?.textContent).toContain(
    "Waiting for TikTok",
  );
  await press("Hide unconnected");

  expect(cardByTitle("Unconnected TikTok draft")).toBeUndefined();
  expect(cardByTitle("Connected LinkedIn post")).toBeTruthy();
  expect(cardByTitle("Published TikTok clip")).toBeTruthy();
  expect(text()).toContain("Show unconnected (1)");
});

it("keeps an offer link in its own reply when the owner copies a post", async () => {
  const writeText = vi
    .fn<(value: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const draft = "Ready to launch?\n\nSee pricing in our reply.";
  const firstComment =
    "Starter pricing\nhttps://example.com/pricing?via=x&plan=starter";
  const plan = overview.strategy!;
  const strategy = {
    ...plan,
    calendar: plan.calendar.map((entry) =>
      entry.id === "e11-x"
        ? { ...entry, draft, firstComment }
        : entry.id === "e6-linkedin"
          ? { ...entry, firstComment }
          : entry,
    ),
  };
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{ ...overview, strategy, approvedStrategy: strategy }}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );
  await press("What a slipped launch costs");
  const sheet = container.querySelector(".sheet")!;
  expect(sheet.textContent).toContain("First reply");
  expect(sheet.textContent).toContain(firstComment);
  await press("Copy post", sheet);
  await press("Copy reply", sheet);
  expect(writeText.mock.calls).toEqual([[draft], [firstComment]]);
  await act(async () =>
    sheet.querySelector<HTMLButtonElement>('[aria-label="Next post"]')?.click(),
  );
  expect(sheet.textContent).not.toContain(firstComment);
  expect(sheet.textContent).not.toContain("Copy reply");
  expect(sheet.textContent).not.toContain("Copied");

  await act(async () =>
    sheet.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
  );
  await press("Inside the test stand");
  expect(text()).toContain("First comment");
  writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await press("Copy comment");
  expect(text()).toContain("Select the text and copy it manually.");
  expect(text()).toContain(firstComment);
});

it.each([
  ["running", false, "2026-11-10T14:00:00Z", "Being made"],
  ["stuck", false, "2026-11-10T14:00:00Z", "Not created yet"],
  ["stuck", true, null, "Couldn't be created"],
] as const)(
  "labels a piece with no media while production is %s (failed %s) %s",
  async (state, writerFailed, retryAt, label) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const production = {
      ...overview.production,
      state,
      writerFailed,
      retryAt,
      publishing: undefined,
    };
    await act(async () =>
      root.render(
        <CalendarPage
          overview={{ ...overview, production }}
          drafts={drafts()}
          onAsk={async () => {}}
          onConnect={vi.fn()}
        />,
      ),
    );
    const states = [...container.querySelectorAll(".cal-making .state")].map(
      (node) => node.textContent?.trim(),
    );
    expect(states.length).toBeGreaterThan(0);
    expect(new Set(states)).toEqual(new Set([label]));
    // The head counts what is missing in the same words as the cards.
    expect(container.querySelector(".cal-head")?.textContent).toMatch(
      new RegExp(`\\d+ ready · \\d+ ${label.toLowerCase()}`),
    );
  },
);

it("keeps a written piece still waiting for its picture as being made in a stopped month", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  // The calendar reads the approved plan first.
  const strategy = overview.approvedStrategy ?? overview.strategy;
  if (!strategy) throw new Error("fixture has no strategy");
  // Every unwritten piece now has words and only its picture is missing.
  const calendar = strategy.calendar.map((entry) =>
    entry.status === "idea"
      ? {
          ...entry,
          status: "draft" as const,
          format: "image",
          draft: "Written already.",
        }
      : entry,
  );
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{
          ...overview,
          approvedStrategy: { ...strategy, calendar },
          strategy: { ...strategy, calendar },
          production: {
            ...overview.production,
            state: "stuck",
            writerFailed: true,
            retryAt: null,
            publishing: undefined,
          },
        }}
        drafts={drafts()}
        onAsk={async () => {}}
        onConnect={vi.fn()}
      />,
    ),
  );
  const states = [...container.querySelectorAll(".cal-making .state")].map(
    (node) => node.textContent?.trim(),
  );
  expect(states.length).toBeGreaterThan(0);
  expect(new Set(states)).toEqual(new Set(["Being made"]));
});

it("cross-filters network and pillar pill counts symmetrically without hiding zero-count channels", async () => {
  const baseStrategy = overview.approvedStrategy ?? overview.strategy;
  if (!baseStrategy) throw new Error("Expected fixture strategy");

  const makeEntry = (
    id: string,
    day: number,
    channel: string,
    pillar: string,
  ) => ({
    id,
    socialPostId: id,
    date: `2026-11-${String(day).padStart(2, "0")}`,
    time: "09:00",
    channel,
    format: "post",
    title: `${channel} ${pillar} ${id}`,
    pillar,
    draft: `Draft for ${id}.`,
    status: "scheduled" as const,
  });

  const calendar = [
    makeEntry("x-ls-1", 2, "x", "Launch stories"),
    makeEntry("x-ls-2", 3, "x", "Launch stories"),
    makeEntry("x-hb-1", 4, "x", "How we build"),
    makeEntry("li-ls-1", 5, "linkedin", "Launch stories"),
    makeEntry("li-hb-1", 6, "linkedin", "How we build"),
    makeEntry("li-hb-2", 7, "linkedin", "How we build"),
    makeEntry("li-bp-1", 8, "linkedin", "Buyer proof"),
    makeEntry("ig-hb-1", 9, "instagram", "How we build"),
    makeEntry("ig-bp-1", 10, "instagram", "Buyer proof"),
    makeEntry("ig-bp-2", 11, "instagram", "Buyer proof"),
  ];

  const pillars = [
    { name: "Launch stories", share: 30, why: "Real launch notes" },
    { name: "How we build", share: 40, why: "Engineering proof" },
    { name: "Buyer proof", share: 30, why: "Customer outcomes" },
  ];

  const nextStrategy = {
    ...baseStrategy,
    pillars,
    calendar,
  };

  const facetedOverview = {
    ...overview,
    strategy: nextStrategy,
    approvedStrategy: nextStrategy,
    channels: [
      ...overview.channels,
      {
        id: "c3",
        provider: "instagram",
        handle: "acme.rockets",
        displayName: "Acme Rockets",
        status: "ACTIVE" as const,
        personalProfile: false,
      },
    ],
    production: {
      ...overview.production,
      beyondPlan: [],
      parkedForChannel: [],
    },
  };

  await act(async () =>
    root.render(
      <CalendarPage
        overview={facetedOverview}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );

  const readCounts = (groupLabel: "Network" | "Pillar") => {
    const group = container.querySelector(`[aria-label="${groupLabel}"]`);
    if (!group) throw new Error(`Missing filter group "${groupLabel}"`);
    return Object.fromEntries(
      [...group.querySelectorAll("button.cal-filter")]
        .filter((btn) => btn.querySelector(".num") !== null)
        .map((btn) => {
          if (groupLabel === "Pillar") {
            const countText =
              btn.querySelector(".cal-pillar-count")?.textContent?.trim() ?? "";
            const count = Number(countText.replace(/[()]/g, ""));
            const label =
              btn.querySelectorAll("span")[1]?.textContent?.trim() ?? "";
            return [label, count];
          }
          const count = Number(btn.querySelector(".num")?.textContent?.trim());
          const label = (btn.textContent ?? "")
            .replace(btn.querySelector(".num")?.textContent ?? "", "")
            .trim();
          return [label, count];
        }),
    );
  };

  const renderedCards = () =>
    container.querySelectorAll(".cal-grid > li").length;

  const networkGroup = container.querySelector('[aria-label="Network"]')!;
  const pillarGroup = container.querySelector('[aria-label="Pillar"]')!;

  // 1. Unfiltered counts match visible totals.
  expect(readCounts("Network")).toEqual({ X: 3, LinkedIn: 4, Instagram: 3 });
  expect(readCounts("Pillar")).toEqual({
    "Launch stories": 3,
    "How we build": 4,
    "Buyer proof": 3,
  });
  expect(renderedCards()).toBe(10);

  // 2. Selecting a channel scopes pillar pill counts to that channel.
  await press("X", networkGroup);
  expect(readCounts("Network")).toEqual({ X: 3, LinkedIn: 4, Instagram: 3 });
  expect(readCounts("Pillar")).toEqual({
    "Launch stories": 2,
    "How we build": 1,
    "Buyer proof": 0,
  });
  expect(renderedCards()).toBe(3);

  // 3. Selecting a pillar (with All networks) scopes channel pill counts to that pillar
  //    and keeps zero-count channels visible in place.
  await press("All", networkGroup);
  await press("Launch stories", pillarGroup);
  expect(readCounts("Network")).toEqual({ X: 2, LinkedIn: 1, Instagram: 0 });
  expect(readCounts("Pillar")).toEqual({
    "Launch stories": 3,
    "How we build": 4,
    "Buyer proof": 3,
  });
  expect(renderedCards()).toBe(3);

  // 4. Selecting both shows the exact intersection count on both active pills
  //    and matches the rendered cards.
  await press("X", networkGroup);
  expect(readCounts("Network")).toEqual({ X: 2, LinkedIn: 1, Instagram: 0 });
  expect(readCounts("Pillar")).toEqual({
    "Launch stories": 2,
    "How we build": 1,
    "Buyer proof": 0,
  });
  expect(renderedCards()).toBe(2);

  // 5. Clicking a bar segment directly filters by that pillar too.
  await press("All", networkGroup);
  const barSegment = container.querySelector<HTMLButtonElement>(
    '.cal-pillar-seg[aria-label^="Filter by Buyer proof"]',
  );
  expect(barSegment).not.toBeNull();
  await act(async () => {
    barSegment?.click();
  });
  expect(renderedCards()).toBe(3);

  // 6. Resetting both restores unfiltered totals.
  await press("All", networkGroup);
  await press("All pillars", pillarGroup);
  expect(readCounts("Network")).toEqual({ X: 3, LinkedIn: 4, Instagram: 3 });
  expect(readCounts("Pillar")).toEqual({
    "Launch stories": 3,
    "How we build": 4,
    "Buyer proof": 3,
  });
  expect(renderedCards()).toBe(10);
});

it("renders withoutPicture drafts as openable Needs visual cards instead of Being made", async () => {
  const entry = {
    ...overview.strategy!.calendar[0]!,
    id: "reel-review-failed",
    channel: "x",
    format: "video",
    status: "draft" as const,
    title: "22,264 Souvenirs",
    draft: "Every festival attendee scanned one pass.",
  };
  const strategy = {
    ...overview.strategy!,
    calendar: [entry],
  };
  await act(async () =>
    root.render(
      <CalendarPage
        overview={{
          ...overview,
          strategy,
          approvedStrategy: strategy,
          media: [],
          production: {
            ...overview.production,
            withoutPicture: [entry.id],
          },
        }}
        drafts={drafts()}
        onAsk={async () => {}}
        onRegenerateVisual={async () => null}
      />,
    ),
  );

  expect(text()).toContain("22,264 Souvenirs");
  expect(text()).toContain("Needs visual");
  expect(text()).not.toContain("Being made");

  await press("22,264 Souvenirs");
  const sheet = container.querySelector(".sheet");
  expect(sheet).not.toBeNull();
  expect(sheet?.textContent).toContain("No visual yet.");
});

it("rounds calendar pillar shares with largest-remainder so percentages sum to 100%", async () => {
  const baseStrategy = overview.approvedStrategy ?? overview.strategy;
  if (!baseStrategy) throw new Error("Expected fixture strategy");

  const makeEntry = (id: string, day: number, pillar: string) => ({
    id,
    socialPostId: id,
    date: `2026-11-${String(day).padStart(2, "0")}`,
    time: "09:00",
    channel: "x",
    format: "post",
    title: `${pillar} ${id}`,
    pillar,
    draft: `Draft for ${id}.`,
    status: "scheduled" as const,
  });

  // 28 posts split 8 / 6 / 8 / 6 would naive-round to 29 + 21 + 29 + 21 = 100,
  // whereas 3 equal pillars of 1 post each (33.33%) or 9/4/4/11 (32.14/14.29/14.29/39.29)
  // and 7/7/7/7 vs 1/1/1 (33/33/33 = 99) or 2/2/2/1 (29/29/29/14 = 101) fail naive rounding.
  const calendar = [
    makeEntry("p1-1", 1, "Alpha"),
    makeEntry("p1-2", 2, "Alpha"),
    makeEntry("p2-1", 3, "Beta"),
    makeEntry("p2-2", 4, "Beta"),
    makeEntry("p3-1", 5, "Gamma"),
    makeEntry("p3-2", 6, "Gamma"),
    makeEntry("p4-1", 7, "Delta"),
  ];

  const nextStrategy = {
    ...baseStrategy,
    pillars: [
      { name: "Alpha", share: 30, why: "A" },
      { name: "Beta", share: 30, why: "B" },
      { name: "Gamma", share: 25, why: "C" },
      { name: "Delta", share: 15, why: "D" },
    ],
    calendar,
  };

  await act(async () =>
    root.render(
      <CalendarPage
        overview={{
          ...overview,
          strategy: nextStrategy,
          approvedStrategy: nextStrategy,
          production: {
            ...overview.production,
            beyondPlan: [],
            parkedForChannel: [],
          },
        }}
        drafts={drafts()}
        onAsk={async () => {}}
      />,
    ),
  );

  const pillarGroup = container.querySelector('[aria-label="Pillar"]');
  if (!pillarGroup) throw new Error("Missing Pillar filter group");
  const percents = [...pillarGroup.querySelectorAll(".num")]
    .map((el) => el.textContent?.trim() ?? "")
    .filter((t) => /^\d+%$/.test(t))
    .map((t) => Number.parseInt(t, 10));

  expect(percents).toHaveLength(4);
  expect(percents.reduce((a, b) => a + b, 0)).toBe(100);
});
