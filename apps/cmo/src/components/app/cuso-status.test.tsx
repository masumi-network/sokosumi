import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { todayLine } from "../../lib/today";
import { cmoOverview, cmoStrategyVersion } from "../../test-fixtures/cmo";
import { CusoStatus, cusoBubble } from "./cuso-status";

const NOW = new Date("2026-11-05T12:00:00Z");
const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));
const channel = {
  id: "c1",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};
const report = (at: string) => ({
  id: "u1",
  kind: "daily" as const,
  headline: "Scheduled two posts",
  at: new Date(at),
  revertible: false,
  revertedAt: null,
  posts: [],
  media: [],
});
const production = (
  patch: Partial<ReturnType<typeof cmoOverview>["production"]>,
) => ({
  state: "ready" as const,
  ready: 11,
  total: 11,
  written: 11,
  pictured: 0,
  needPictures: 0,
  finishedAt: null,
  pillars: null,
  level: "all_in" as const,
  beyondPlan: [],
  parkedForChannel: [],
  withoutPicture: [],
  retryAt: null,
  writerFailed: false,
  floor: null,
  ...patch,
});

const cases = [
  {
    name: "researching reads",
    patch: {
      ...approved,
      channels: [channel],
      learning: "running" as const,
    },
    pose: "reading",
    art: "researching",
    clip: "research",
    line: "Learning",
  },
  {
    name: "planning the month shows idea without confused",
    patch: {
      ...approved,
      channels: [channel],
      botStatus: "RUNNING" as const,
      production: production({ state: "planning", ready: 0, total: 6 }),
    },
    pose: "reading",
    art: "idea",
    clip: "idea",
    line: "Planning your month",
  },
  {
    name: "writing posts shows his writing pose",
    patch: {
      ...approved,
      channels: [channel],
      production: production({
        state: "running",
        written: 4,
        ready: 0,
        total: 11,
      }),
    },
    pose: "reading",
    art: "writing",
    clip: "write",
    line: "1 of 1 made",
  },
  {
    name: "making visuals shows his painting pose",
    patch: {
      ...approved,
      channels: [channel],
      production: production({
        state: "running",
        written: 11,
        pictured: 2,
        needPictures: 5,
        ready: 4,
      }),
    },
    pose: "reading",
    art: "creating",
    clip: "create",
    line: "1 of 1 made",
  },
  {
    name: "scheduling posts finishes with his checkmark pose",
    patch: {
      ...approved,
      channels: [channel],
      production: production({ state: "running", ready: 8 }),
    },
    pose: "reading",
    art: "correct",
    clip: "correct",
    // The month's posts, as Today and the Calendar count them, not the
    // pieces Core's run still makes (8 of 11).
    line: "1 of 1 made",
  },
  {
    name: "chatting / thinking uses his thinking pose",
    patch: {
      ...approved,
      channels: [channel],
      botStatus: "RUNNING" as const,
      production: production({}),
    },
    pose: "thinking",
    art: "thinking",
    clip: "think",
    line: "Working",
  },
  {
    name: "waiting for a channel uses his watching pose",
    patch: {
      ...approved,
      channels: [],
      production: production({}),
    },
    pose: "needs-you",
    art: "watching",
    clip: "watch",
    line: "Waiting for a channel",
  },
  {
    name: "a plan waiting for approval needs the owner",
    patch: {},
    pose: "needs-you",
    art: "pointing",
    clip: "point",
    line: "need you",
  },
  {
    name: "paused out of credits shows his confused pose",
    patch: {
      ...approved,
      channels: [channel],
      billing: {
        ...cmoOverview().billing,
        availableCredits: 0,
      },
      production: production({}),
    },
    pose: "needs-you",
    art: "confused",
    clip: "confused",
    line: "Out of credits",
  },
  {
    name: "a fresh report shows reporting",
    patch: {
      ...approved,
      channels: [channel],
      production: production({}),
      updates: [report("2026-11-05T09:00:00Z")],
    },
    pose: "reporting",
    art: "friendly",
    clip: "idle",
    line: null,
  },
  {
    name: "idle is done",
    patch: {
      ...approved,
      channels: [channel],
      production: production({}),
      updates: [report("2026-11-01T09:00:00Z")],
    },
    pose: "done",
    art: "correct",
    clip: "correct",
    line: null,
  },
];

it.each(cases)("Cuso's status: $name", ({ patch, pose, art, clip, line }) => {
  const html = renderToStaticMarkup(
    <CusoStatus
      overview={cmoOverview(patch)}
      view="today"
      now={NOW}
      onOpen={() => {}}
    />,
  );
  expect(html).toContain(`data-art="${art}"`);
  expect(html).toContain(`data-clip="${clip}"`);
  expect(html).toContain(`data-pose="${pose}"`);
  // His bubble always says the state in words; the character stage is decoration.
  expect(html).toContain('class="cuso-says"');
  expect(html).toMatch(/class="cuso-figure" aria-hidden="true"/);
  if (line) expect(html).toContain(line);
  // Working shows the working dot in his bubble.
  expect(html.includes("ob-box-dot")).toBe(
    pose === "reading" || pose === "thinking",
  );
});

const calm = cmoOverview({
  ...approved,
  channels: [channel],
  production: production({}),
});

it("points at the owner whenever something needs them, on every page", () => {
  const overview = cmoOverview();
  for (const view of ["chat", "calendar", "settings"] as const) {
    expect(cusoBubble(overview, view, NOW)).toMatchObject({
      art: "pointing",
      clip: "point",
      line: expect.stringMatching(/(One thing needs you|\d+ things need you)/),
    });
  }
});

it("on Today, turns his pill into a button that shows what needs the owner", () => {
  const home = renderToStaticMarkup(
    <CusoStatus
      overview={cmoOverview()}
      view="today"
      now={NOW}
      onOpen={() => {}}
    />,
  );
  expect(home).toMatch(/<button type="button" class="cuso-says"[^>]*Show it/);
});

it("speaks about the page while nothing needs the owner", () => {
  expect(cusoBubble(calm, "chat", NOW).line).toBe("I'm listening");
  expect(cusoBubble(calm, "strategy", NOW).line).toBe("This is how we win");
  expect(cusoBubble(calm, "today", NOW).line).toBe("On schedule");
  expect(cusoBubble(calm, "calendar", NOW).line).toBe("1 post is scheduled");
  // A page with nothing of its own to say keeps his state.
  const nothingOut = cmoOverview({
    ...approved,
    channels: [channel],
    production: production({}),
    posts: { draft: 0, scheduled: 0, published: 0, failed: 0 },
  });
  expect(cusoBubble(nothingOut, "calendar", NOW).line).toBe("On schedule");
});

it("keeps saying what he makes while he works, whatever the page", () => {
  const making = cmoOverview({
    ...approved,
    channels: [channel],
    production: production({
      state: "running",
      written: 2,
      ready: 0,
      total: 11,
    }),
  });
  expect(cusoBubble(making, "chat", NOW)).toMatchObject({
    art: "writing",
    clip: "write",
    line: "1 of 1 made",
  });
});

it("opens Today from a pill link on every page but Today itself", () => {
  const away = renderToStaticMarkup(
    <CusoStatus overview={calm} view="chat" now={NOW} onOpen={() => {}} />,
  );
  // A real link, so it opens in a new tab too and takes the focus ring.
  expect(away).toMatch(/<a class="cuso-says"[^>]*href="\/"/);
  expect(away).toContain("Open Today");
  expect(away).toContain('class="cuso-dot"');
  const home = renderToStaticMarkup(
    <CusoStatus overview={calm} view="today" now={NOW} onOpen={() => {}} />,
  );
  expect(home).not.toContain("<a ");
  expect(home).toContain("On schedule");
});

it("renders landing-style transparent video and theme-aware SVG fallbacks on the sidebar stage", () => {
  const html = renderToStaticMarkup(
    <CusoStatus overview={calm} view="chat" now={NOW} onOpen={() => {}} />,
  );
  const expected = cusoBubble(calm, "chat", NOW);
  expect(html).toContain('class="cuso-figure" aria-hidden="true"');
  expect(html).toContain('class="cuso-figure-stage"');
  expect(html).toContain(`/cuso/anim/cuso-${expected.clip}.webm`);
  expect(html).toContain(`/cuso/anim/cuso-${expected.clip}.mov`);
  expect(html).toContain(`src="/cuso/${expected.art}.svg"`);
  expect(html).toContain(`src="/cuso/${expected.art}-dark.svg"`);
  expect(html).not.toContain(".png");
  expect(html).not.toContain("cuso-scenery");
  expect(html).not.toContain("poses.svg");
});

it("keeps Cuso's animation clip steady across page switches while updating his idle line", () => {
  const base = cusoBubble(calm, "today", NOW);
  for (const view of [
    "chat",
    "calendar",
    "results",
    "seo",
    "competitors",
    "trends",
    "strategy",
    "brain",
    "channels",
    "settings",
  ] as const) {
    const bubble = cusoBubble(calm, view, NOW);
    expect(bubble.art).toBe(base.art);
    expect(bubble.clip).toBe(base.clip);
  }
  expect(cusoBubble(calm, "trends", NOW).line).toBe(
    "Watching what works right now",
  );
  // What needs the owner still comes first.
  expect(cusoBubble(cmoOverview(), "seo", NOW).art).toBe("pointing");
});

it("says the month stopped on every page with confused art, never a calm page line", () => {
  const stuck = cmoOverview({
    ...approved,
    channels: [channel],
    production: production({ state: "stuck", ready: 4 }),
  });
  for (const view of ["today", "calendar", "settings"] as const) {
    const bubble = cusoBubble(stuck, view, NOW);
    expect(bubble.line).toMatch(/^Month stopped at \d+ of \d+$/);
    expect(bubble.art).toBe("confused");
    expect(bubble.clip).toBe("confused");
  }
});

it("calls a mostly made stopped month a detail: what is ready, what is missing, nothing to do", () => {
  const calendar = Array.from({ length: 10 }, (_, index) => ({
    id: `p${index}`,
    date: `2026-11-${String(10 + index).padStart(2, "0")}`,
    channel: "linkedin",
    title: `Post ${index}`,
    format: "post",
    status: index === 9 ? ("idea" as const) : ("scheduled" as const),
  }));
  const base = cmoOverview();
  const strategy = base.strategy ? { ...base.strategy, calendar } : null;
  const stuck = cmoOverview({
    ...approved,
    channels: [channel],
    strategy,
    approvedStrategy: strategy,
    production: production({ state: "stuck", ready: 9, total: 10 }),
  });
  const bubble = cusoBubble(stuck, "calendar", NOW);
  expect(bubble.line).toBe("1 post not created yet");
  expect(todayLine(stuck, 1, NOW)).toBe(
    "One thing needs you. I try the last post again soon.",
  );
  expect(bubble.art).toBe("friendly");
  expect(bubble.note?.title).toBe("9 of 10 posts are created");
  expect(bubble.note?.body).toBe(
    "The last post still needs its picture or video. My last try made nothing new, so I try again soon. Nothing for you to do.",
  );
  const html = renderToStaticMarkup(
    <CusoStatus overview={stuck} view="calendar" now={NOW} onOpen={() => {}} />,
  );
  expect(html).toContain('role="tooltip"');
  expect(html).toContain("9 of 10 posts are created");
});

it("speaks as I in a stopped month's note when little is made and Core gave up", () => {
  const stuck = cmoOverview({
    ...approved,
    channels: [channel],
    production: production({
      state: "stuck",
      ready: 4,
      writerFailed: true,
      retryAt: null,
    }),
  });
  const bubble = cusoBubble(stuck, "calendar", NOW);
  expect(bubble.line).toBe("Month unfinished");
  expect(bubble.note?.body).toBe(
    "I couldn't create the rest, and our team has been told. I won't try again on my own.",
  );
});

it("lists a failed first comment in the needs note, the row the count includes", () => {
  const base = cmoOverview({ ...approved, channels: [channel] });
  const [first, ...rest] = base.strategy?.calendar ?? [];
  if (!first) throw new Error("fixture has an entry");
  const failed = {
    ...first,
    status: "published" as const,
    firstComment: "Link in the comments",
    firstCommentStatus: "failed" as const,
  };
  const strategy = base.strategy
    ? { ...base.strategy, calendar: [failed, ...rest] }
    : null;
  const overview = { ...base, strategy, approvedStrategy: strategy };
  const bubble = cusoBubble(overview, "calendar", NOW);
  expect(bubble.line).toBe("One thing needs you");
  expect(bubble.note).toEqual({
    title: "One thing needs you",
    items: [`First comment not sent: ${first.title}`],
    body: "Today lists each one.",
  });
});

it("explains waiting for a channel even when no post waits on one yet", () => {
  const base = cmoOverview();
  const strategy = base.strategy
    ? {
        ...base.strategy,
        calendar: base.strategy.calendar.map((entry) => ({
          ...entry,
          date: "2026-11-20",
          status: "idea" as const,
        })),
      }
    : null;
  const waiting = cmoOverview({
    ...approved,
    channels: [],
    strategy,
    approvedStrategy: strategy,
  });
  const bubble = cusoBubble(waiting, "calendar", NOW);
  expect(bubble.line).toBe("Waiting for a channel");
  expect(bubble.note).toEqual({
    title: "No social account connected yet",
    body: "Connect one in Channels and I start posting your month.",
  });
});

it("counts the month while the next run is about to start, not on schedule", () => {
  const starting = cmoOverview({
    ...approved,
    channels: [channel],
    production: production({ state: "starting", written: 4, ready: 4 }),
  });
  expect(cusoBubble(starting, "today", NOW)).toMatchObject({
    art: "writing",
    clip: "write",
    busy: true,
    line: expect.stringMatching(/^\d+ of \d+ made$/),
  });
});
