import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CmoOverview } from "@sokosumi/core-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { APPROVED_BY_OWNERS } from "../lib/approvers";
import { planWeeks } from "../lib/calendar";
import { toCusoMessages } from "../lib/chat-messages";
import { buildThread, cusoStatus } from "../lib/thread";
import { VIEW_PATHS, viewFromPath } from "../lib/views";
import {
  cmoBilling,
  cmoChatMessage,
  cmoStrategyVersion,
  cmoOverview as overview,
  cmoStrategy as strategy,
} from "../test-fixtures/cmo";
import { SearchAdControl } from "./ads";
import { AdsPanel } from "./app/ads-panel";
import { CalendarPage } from "./app/calendar-page";
import {
  CompetitorWeekCard,
  LearningCard,
  learningSteps,
  StrategyCard,
  UpdateCard,
} from "./app/cards";
import { ChannelsPage } from "./app/channels-page";
import { renderInline } from "./app/cmo-app";
import { ResultsLead, ResultsPage } from "./app/pages";
import { StrategyPage, StrategyVersions } from "./app/strategy-page";
import { voiceDetail } from "./brand-profile";
import { Onboarding } from "./onboarding";
import { StartOver } from "./start-over";

// Meta ads are off (META_ADS_OFFERED); these cover the flow for when it is on.
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  META_ADS_OFFERED: true,
}));

const noop = {
  approve: async () => {},
  revert: async () => {},
  retryLearning: async () => null,
  compose: () => {},
  open: () => {},
  topUp: null,
  drafts: {
    approve: async () => null,
    decline: async () => null,
    edit: async () => null,
    tikTokCreator: async () => ({ creator: null, error: null }),
  },
};

describe("Onboarding", () => {
  it("asks only for the website", () => {
    const html = renderToStaticMarkup(
      <Onboarding onboard={async (state) => state} />,
    );
    expect(html).toContain('name="websiteUrl"');
    expect(html).not.toContain('name="goals"');
    expect(html).not.toContain("Main goal");
    expect(html).not.toContain("workspaceId");
  });

  it("starts with the website the sign-up link carried", () => {
    const html = renderToStaticMarkup(
      <Onboarding websiteUrl="nmkr.io" onboard={async (state) => state} />,
    );
    expect(html).toContain('value="nmkr.io"');
  });
});

describe("calendar", () => {
  it("frames a plan that runs into the next month by its own weeks", () => {
    const calendar = [{ date: "2026-10-27" }, { date: "2026-11-21" }];
    const weeks = planWeeks(calendar);
    // 27 October 2026 is a Tuesday: the first week starts Monday the 26th.
    expect(weeks[0]?.start).toBe("2026-10-26");
    expect(weeks.at(-1)?.days).toContain("2026-11-21");
  });
});

describe("thread", () => {
  it("orders messages and cards by time", () => {
    const messages = toCusoMessages([cmoChatMessage()]);
    const kinds = buildThread(overview(), messages).map((item) => item.kind);
    expect(kinds).toEqual(["learning", "brandBrain", "strategy", "message"]);
  });

  it("shows a report's message in the room as its card, once", () => {
    const messages = toCusoMessages([
      cmoChatMessage(),
      cmoChatMessage({
        id: "report-1",
        content: "Week 1",
        createdAt: new Date("2026-10-01T09:04:00Z"),
      }),
    ]);
    const update = {
      id: "report-1",
      at: new Date("2026-10-01T09:04:00Z"),
      kind: "weekly" as const,
      headline: "Week 1",
      done: [],
      upNext: [],
      changes: [],
      revertible: false,
      revertedAt: null,
      posts: [],
      media: [],
    };
    const thread = buildThread(overview({ updates: [update] }), messages);
    expect(thread.map((item) => item.kind)).toEqual([
      "learning",
      "brandBrain",
      "strategy",
      "message",
      "update",
    ]);
  });

  it("asks to connect only after approval, never to subscribe", () => {
    const before = buildThread(overview(), []).map((item) => item.kind);
    expect(before).not.toContain("connect");
    const after = buildThread(
      overview(cmoStrategyVersion(new Date("2026-10-01T09:05:00Z"))),
      [],
    ).map((item) => item.kind);
    expect(after.slice(-2)).toEqual(["welcome", "connect"]);
  });

  it("shows making the month as one progress card, not Cuso's round reports", () => {
    const approvedAt = new Date("2026-10-01T09:05:00Z");
    const round = (id: string, at: string) => ({
      id,
      at: new Date(at),
      kind: "production" as const,
      headline: "Partly produced",
      done: [],
      upNext: [],
      changes: [],
      revertible: false,
      revertedAt: null,
      posts: [],
      media: [],
    });
    const thread = buildThread(
      overview({
        ...cmoStrategyVersion(approvedAt),
        production: {
          state: "running",
          ready: 16,
          total: 40,
          written: 16,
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
          floor: null,
        },
        updates: [
          round("r1", "2026-10-01T10:00:00Z"),
          round("r2", "2026-10-01T10:20:00Z"),
        ],
      }),
      [],
    );
    expect(thread.filter((item) => item.kind === "update")).toEqual([]);
    expect(thread.filter((item) => item.kind === "production")).toEqual([
      { kind: "production", at: "2026-10-01T10:20:00.000Z" },
    ]);
  });

  it("leaves out a background run's empty follow-up", () => {
    const messages = toCusoMessages([
      cmoChatMessage({ id: "empty", content: "Nothing to add." }),
    ]);
    expect(messages).toEqual([]);
  });

  it("opens on one welcome once hired, not the hiring messages", () => {
    const approvedAt = new Date("2026-10-01T09:05:00Z");
    const messages = toCusoMessages([
      cmoChatMessage({
        id: "research",
        createdAt: new Date("2026-10-01T09:01:00Z"),
      }),
      cmoChatMessage({
        id: "later",
        createdAt: new Date("2026-10-02T08:00:00Z"),
      }),
    ]);
    const thread = buildThread(
      overview(cmoStrategyVersion(approvedAt)),
      messages,
    );
    expect(thread.map((item) => item.kind)).toEqual([
      "welcome",
      "connect",
      "message",
    ]);
    expect(thread[2]).toMatchObject({ message: { id: "later" } });
  });

  it("shows a changed plan that waits for approval after hiring", () => {
    // Approving a version clears the earlier approval; hiredAt stays.
    const thread = buildThread(
      overview({
        ...cmoStrategyVersion(null, new Date("2026-10-03T10:00:00Z")),
        hiredAt: new Date("2026-10-01T09:05:00Z"),
      }),
      [],
    );
    // The connect card stays: the month runs on the approved plan meanwhile.
    expect(thread.map((item) => item.kind)).toEqual([
      "welcome",
      "connect",
      "strategy",
    ]);
  });

  it("says what Cuso is waiting for", () => {
    expect(
      cusoStatus(overview({ brandBrain: null, learning: "running" })),
    ).toBe("Learning");
    expect(cusoStatus(overview({ brandBrain: null, learning: "failed" }))).toBe(
      "Stopped",
    );
    expect(cusoStatus(overview())).toBe("Waiting for approval");
    expect(
      cusoStatus(
        overview({
          ...cmoStrategyVersion(new Date()),
          billing: cmoBilling({ availableCredits: 0 }),
        }),
      ),
    ).toBe("Paused");
  });
});

describe("learning steps", () => {
  it("ticks only what the Brand Brain actually confirmed", () => {
    const brain = overview().brandBrain;
    if (!brain) throw new Error("fixture");
    const steps = learningSteps({
      ...brain,
      audience: ["Not confirmed yet."],
      products: ["Rockets"],
    });
    expect(Object.fromEntries(steps)).toEqual({
      Website: true,
      Products: true,
      Audience: false,
      Competitors: false,
      "Existing marketing": false,
    });
  });
});

describe("cards", () => {
  it("shows the competitors' week as one card: a line per move, the big one called out", () => {
    const html = renderToStaticMarkup(
      <CompetitorWeekCard
        actions={noop}
        week={{
          checkDay: "2026-11-16",
          moves: [
            {
              competitor: "Calendly",
              text: "Calendly raised Standard from $10 to $12 per seat.",
              source: {
                label: "Calendly",
                url: "https://calendly.com/pricing",
              },
              big: true,
              meaning: "Your Teams plan is now the cheaper one.",
              move: "Lead your pricing page with the price per seat.",
            },
            {
              competitor: "Zcal",
              text: "Zcal added team pages.",
              source: { label: "zcal.co", url: "https://zcal.co/blog/teams" },
              big: false,
              meaning: "Never shown in chat.",
              move: "Never shown in chat.",
            },
          ],
        }}
      />,
    );
    expect(html.match(/class="card"/g)).toHaveLength(1);
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain("What your competitors did this week");
    expect(html).toContain('href="https://calendly.com/pricing"');
    expect(html).toContain("Your Teams plan is now the cheaper one.");
    expect(html).not.toContain("Never shown in chat.");
    expect(html).toContain(">See every move<");
  });

  it("offers Change and Pause on what is up next only after approval", () => {
    const update = {
      id: "u0",
      at: new Date("2026-10-05T09:00:00Z"),
      kind: "daily" as const,
      headline: "Plan updated",
      done: [],
      upNext: ["Draft the first LinkedIn post"],
      changes: [],
      revertible: false,
      revertedAt: null,
      posts: [],
      media: [],
    };
    const before = renderToStaticMarkup(
      <UpdateCard update={update} actions={noop} approved={false} />,
    );
    expect(before).not.toContain(">Pause<");
    expect(before).not.toContain("No approvals needed");
    const after = renderToStaticMarkup(
      <UpdateCard update={update} actions={noop} approved />,
    );
    expect(after).toContain(">Pause<");
    const history = renderToStaticMarkup(
      <UpdateCard update={update} actions={noop} approved={false} superseded />,
    );
    expect(history).not.toContain("Draft the first LinkedIn post");
  });

  it("shows what Cuso did on a request as his own words, flat", () => {
    const html = renderToStaticMarkup(
      <UpdateCard
        update={{
          id: "u0",
          at: new Date("2026-11-17T09:00:00Z"),
          kind: "request",
          headline: "X-Post mit Bild zur Freigabe bereit",
          done: ["Bild erstellt", "X-Post entworfen"],
          upNext: ["Post nach deiner Freigabe planen"],
          changes: [],
          revertible: false,
          revertedAt: null,
          posts: [],
          media: [],
        }}
        actions={noop}
        approved
      />,
    );
    expect(
      html
        .replace(/<[^>]+>/g, "|")
        .split("|")
        .filter(Boolean),
    ).toEqual([
      "X-Post mit Bild zur Freigabe bereit",
      "Bild erstellt",
      "X-Post entworfen",
      "Post nach deiner Freigabe planen",
    ]);
    expect(html).not.toContain("card");
    expect(html).not.toContain("<button");
  });

  it("offers to revert a monthly strategy, not a Brand Brain refresh", () => {
    const base = {
      id: "u1",
      at: new Date("2026-10-27T09:00:00Z"),
      headline: "November",
      done: [],
      upNext: [],
      changes: ["Two LinkedIn posts a week instead of three"],
      revertedAt: null,
      posts: [],
      media: [],
    };
    const monthly = renderToStaticMarkup(
      <UpdateCard
        update={{ ...base, kind: "monthly", revertible: true }}
        actions={noop}
        approved
      />,
    );
    expect(monthly).toContain("What changes from this month");
    expect(monthly).toContain("Revert these changes");
    const brand = renderToStaticMarkup(
      <UpdateCard
        update={{ ...base, kind: "brand", revertible: false }}
        actions={noop}
        approved
      />,
    );
    expect(brand).toContain("What changed in the Brand Brain");
    expect(brand).not.toContain("Revert these changes");
  });

  it("offers Try again when learning failed or got stuck", () => {
    const html = renderToStaticMarkup(
      <LearningCard brain={null} state="failed" actions={noop} />,
    );
    expect(html).toContain("Try again");
    expect(html).toContain("Stopped");
    expect(html).not.toContain("step run");
  });

  it("stops the spinner when Cuso finished with questions", () => {
    const html = renderToStaticMarkup(
      <LearningCard brain={null} state="done" actions={noop} />,
    );
    expect(html).toContain("I have a few questions");
    expect(html).not.toContain("step run");
  });

  it("offers the only approval in the strategy proposal", () => {
    const html = renderToStaticMarkup(
      <StrategyCard overview={overview()} actions={noop} />,
    );
    expect(html).toContain("Approve strategy");
    expect(html).toContain("Ask for a change");
    expect(html).toContain("Open full strategy");
  });

  it("shows the strategy as the deck does, without dates or a calendar", () => {
    const html = renderToStaticMarkup(
      <StrategyCard
        overview={overview({
          strategy: {
            ...strategy,
            positioning: "Rockets for teams that ship on time.",
            audience: "Product teams of ten to fifty",
            channels: [
              { channel: "linkedin", cadence: "2 a week" },
              { channel: "LinkedIn", cadence: "1 a week" },
              { channel: "x", cadence: "1 a week" },
            ],
            // Before approval the calendar holds only example posts.
            calendar: strategy.calendar.slice(0, 1),
            monthWriter: { state: "examples", attempts: 0 },
          },
        })}
        actions={noop}
      />,
    );
    expect(html).toContain("ob-deck-title");
    expect(html).toContain("More demo requests");
    expect(html).toContain("Rockets for teams that ship on time.");
    expect(html).toContain("Product teams of ten to fifty");
    expect(html.match(/ob-deck-net-chip/g)).toHaveLength(2);
    expect(html).not.toMatch(/\d+ \w{3} to \d+ \w{3}/);
    expect(html).not.toContain("Calendar");
  });

  it("shows an approved strategy without the button", () => {
    const html = renderToStaticMarkup(
      <StrategyCard
        overview={overview(cmoStrategyVersion(new Date()))}
        actions={noop}
      />,
    );
    expect(html).not.toContain("Approve strategy");
    expect(html).not.toContain("Ask for a change");
    expect(html).toContain("Approved");
    expect(html).toContain("Open full strategy");
  });

  it("tells someone who cannot approve who does", () => {
    const html = renderToStaticMarkup(
      <StrategyCard
        overview={overview({ viewerCanApprove: false })}
        actions={noop}
      />,
    );
    expect(html).not.toContain("Approve strategy");
    expect(html).toContain("Ask for a change");
    expect(html).toContain(APPROVED_BY_OWNERS);
  });

  it("lets a weekly review be reverted, and says when it was", () => {
    const update = {
      id: "u1",
      at: new Date("2026-10-05T09:00:00Z"),
      kind: "weekly" as const,
      headline: "Week 1",
      done: [],
      upNext: [],
      changes: ["Two more LinkedIn posts"],
      results: "No provider metrics yet.",
      revertible: true,
      revertedAt: null,
      posts: [],
      media: [],
    };
    expect(
      renderToStaticMarkup(
        <UpdateCard update={update} actions={noop} approved />,
      ),
    ).toContain("Revert these changes");
    const reverted = renderToStaticMarkup(
      <UpdateCard
        update={{ ...update, revertible: false, revertedAt: new Date() }}
        actions={noop}
        approved
      />,
    );
    expect(reverted).not.toContain("Revert these changes");
    expect(reverted).toContain("Reverted");
  });
});

describe("pages", () => {
  it("gives every page its own address", () => {
    expect(viewFromPath("/")).toBe("today");
    expect(viewFromPath("/chat")).toBe("chat");
    expect(viewFromPath("/brand-brain")).toBe("brain");
    expect(viewFromPath("/strategy/")).toBe("strategy");
    expect(viewFromPath("/brain")).toBeNull();
    expect(VIEW_PATHS.settings).toBe("/settings");
    expect(viewFromPath("/calendar")).toBe("calendar");
  });

  it("reads an older strategy as one headline, the main goal and the weeks", () => {
    const html = renderToStaticMarkup(
      <StrategyPage
        overview={overview({
          strategy: {
            ...strategy,
            goals: ["40 trial sign-ups", "A second goal"],
            why: "Founders read LinkedIn.",
          },
        })}
        onOpenCalendar={() => {}}
        onSetAds={async () => null}
      />,
    );
    expect(html).toContain("40 trial sign-ups");
    expect(html).not.toContain("Up to");
    expect(html).toContain("See your month in the calendar");
    expect(html).not.toContain("Week 1");
    // Parts an older plan does not have stay out instead of showing empty.
    expect(html).not.toContain("What stops people buying");
    expect(html).not.toContain("The mix");
  });

  it("shows real post counts and no invented reach", () => {
    const html = renderToStaticMarkup(
      <ResultsPage
        overview={overview()}
        compose={() => {}}
        openUpdate={() => {}}
        openView={() => {}}
        connectMeasurement={async () => ({ url: null, error: null })}
        ads={{
          loadAdCampaigns: async () => [],
          setAdCampaignStatus: async () => ({ overview: null, error: null }),
        }}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("This month");
    // The fixture's one written post waits for LinkedIn.
    expect(html).toContain("1 post waits for LinkedIn.");
    expect(html).toContain("Shopify");
    expect(html).toContain("once you connect an account");
    expect(html).not.toContain("Sokosumi");
  });

  it("says every week and names the next check's real day, never Monday", () => {
    const approved = overview({
      ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
      updates: [],
      routines: [
        {
          key: "cmo-weekly-review",
          name: "Weekly review",
          when: "Mondays at 09:00",
          description: "",
          // Monday 03:00 in Berlin is still Sunday in New York.
          nextRunAt: new Date("2026-11-23T02:00:00Z"),
          timezone: "America/New_York",
        },
      ],
    });
    const results = (data: typeof approved) =>
      renderToStaticMarkup(
        <>
          <ResultsLead overview={data} />
          <ResultsPage
            overview={data}
            compose={() => {}}
            openUpdate={() => {}}
            openView={() => {}}
            connectMeasurement={async () => ({ url: null, error: null })}
            ads={{
              loadAdCampaigns: async () => [],
              setAdCampaignStatus: async () => ({
                overview: null,
                error: null,
              }),
            }}
            onChange={() => {}}
          />
        </>,
      );
    const html = results(approved);
    expect(html).toContain("checked every week");
    expect(html).toContain("Next check: <time");
    // The day with its time: the site audit runs on another day.
    expect(html).toContain("Sunday 22 November at 21:00");
    expect(html).toContain("The first weekly report arrives on");
    expect(html).not.toContain("Monday");
    // Before approval no review is due, so no day is promised.
    const waiting = results(
      overview({ ...approved, ...cmoStrategyVersion(null) }),
    );
    expect(waiting).not.toContain("Next check");
    expect(waiting).toContain("in the week after you approve the strategy");
  });

  it("links the Ads card to Channels while no ad account is connected", () => {
    const html = renderToStaticMarkup(
      <AdsPanel
        overview={overview({ adProviders: [] })}
        actions={{
          loadAdCampaigns: async () => [],
          setAdCampaignStatus: async () => ({ overview: null, error: null }),
        }}
        onChange={() => {}}
        openView={() => {}}
      />,
    );
    expect(html).toContain('<a href="/channels">Channels</a>');
  });

  it("shows no approval card that would only say No ads", () => {
    const html = renderToStaticMarkup(
      <StrategyPage
        overview={overview({
          ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
          strategy: {
            ...strategy,
            questions: [],
            ads: {
              monthly: 0,
              currency: "USD",
              expect: "Nothing paid.",
              without: "Posts bring the visits.",
              setByOwner: false,
            },
          },
        })}
        onOpenCalendar={() => {}}
        onSetAds={async () => null}
      />,
    );
    expect(html).not.toContain("What you approved");
    expect(html).not.toContain("No ads");
  });

  it("shows no post count, even when the plan makes fewer than planned", () => {
    const base = overview(cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")));
    const [first] = strategy.calendar;
    if (!first) throw new Error("fixture has an entry");
    const calendar = [first, { ...first, id: "beyond" }];
    const html = renderToStaticMarkup(
      <StrategyPage
        overview={{
          ...base,
          strategy: { ...strategy, calendar },
          production: { ...base.production, beyondPlan: ["beyond"] },
        }}
        onOpenCalendar={() => {}}
        onSetAds={async () => null}
      />,
    );
    // No post counts on the Strategy page (owner, 2026-11-23).
    expect(html).not.toContain("2 planned, 1 in your plan");
    expect(html).not.toMatch(/\d+ posts?\b/);
  });

  it("lists only answered questions as approved", () => {
    const html = renderToStaticMarkup(
      <StrategyPage
        overview={overview({
          ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
          strategy: {
            ...strategy,
            questions: [
              {
                id: "q1",
                question: "Sell to teams?",
                statement: "",
                answer: "yes",
              },
              {
                id: "q2",
                question: "Ship weekly?",
                statement: "",
                answer: "unsure",
              },
              { id: "q3", question: "Buyers on X?", statement: "" },
            ],
          },
        })}
        onOpenCalendar={() => {}}
        onSetAds={async () => null}
      />,
    );
    expect(html).toContain("What you approved");
    expect(html).toContain("Sell to teams?");
    expect(html).not.toContain("Ship weekly?");
    expect(html).not.toContain("Buyers on X?");
    expect(html).not.toContain("Not sure");
    expect(html).not.toContain("Not answered");
  });

  it("describes the brand's voice, never a bare rule for Cuso", () => {
    expect(
      voiceDetail({
        tone: "Direct. Plain words.",
        do: ["Name the product or feature"],
        dont: [],
        examples: [],
      }),
    ).toBe("How you write: Plain words.");
    expect(
      voiceDetail({
        tone: "Direct.",
        do: ["Name the product or feature"],
        dont: [],
        examples: [],
      }),
    ).toBe("How you write: Name the product or feature");
  });

  it("marks connected accounts, offers Disconnect when wired, and treats DISCONNECTED as not connected", () => {
    const html = renderToStaticMarkup(
      <ChannelsPage
        overview={overview({
          channels: [
            {
              id: "c1",
              provider: "x",
              handle: "@acme",
              displayName: null,
              status: "ACTIVE",
              personalProfile: false,
            },
            {
              id: "c2",
              provider: "instagram",
              handle: "@old_acme",
              displayName: null,
              status: "DISCONNECTED",
              personalProfile: false,
            },
          ],
        })}
        compose={() => {}}
        connect={async () => ({ url: null, error: null })}
        disconnect={async () => ({ overview: null, error: null })}
        connectAds={async () => ({ url: null, error: null })}
        openNewsletter={() => {}}
        openSeo={() => {}}
        connectMeasurement={async () => ({ url: null, error: null })}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("@acme");
    expect(html).toContain("Connected");
    expect(html).toContain('aria-label="Disconnect X"');
    expect(html).not.toContain("Change");
    expect(html).not.toContain("@old_acme");
    expect(html).not.toContain("Reconnect");
  });

  it("says when LinkedIn posts as the person, and lets the owner change the account", () => {
    const page = (personalProfile: boolean) =>
      renderToStaticMarkup(
        <ChannelsPage
          overview={overview({
            channels: [
              {
                id: "c1",
                provider: "linkedin",
                handle: personalProfile ? "Alice Doe" : "acme",
                displayName: null,
                status: "ACTIVE",
                personalProfile,
              },
            ],
          })}
          compose={() => {}}
          connect={async () => ({ url: null, error: null })}
          change={async () => ({ url: null, error: null })}
          connectAds={async () => ({ url: null, error: null })}
          openNewsletter={() => {}}
          openSeo={() => {}}
          connectMeasurement={async () => ({ url: null, error: null })}
          onChange={() => {}}
        />,
      );
    expect(page(true)).toContain("Alice Doe · your personal profile");
    expect(page(true)).toContain("Change");
    expect(page(false)).not.toContain("personal profile");
  });

  it("offers TikTok only where Core allows connecting it", () => {
    const page = (tiktokEnabled: boolean) =>
      renderToStaticMarkup(
        <ChannelsPage
          overview={overview({ tiktokEnabled })}
          compose={() => {}}
          connect={async () => ({ url: null, error: null })}
          connectAds={async () => ({ url: null, error: null })}
          openNewsletter={() => {}}
          openSeo={() => {}}
          connectMeasurement={async () => ({ url: null, error: null })}
          onChange={() => {}}
        />,
      );
    const row = (html: string) => {
      const from = html.slice(html.indexOf("<b>TikTok</b>"));
      return from.slice(0, from.indexOf("</li>"));
    };
    expect(row(page(true))).toContain("<button");
    // Where Core holds no key for it, there is no row to press.
    expect(page(false)).not.toContain("<b>TikTok</b>");
  });

  it("offers Google setup separately from the Meta connection", () => {
    const html = renderToStaticMarkup(
      <ChannelsPage
        overview={overview({
          adProviders: ["google_ads"],
          viewerCanApprove: true,
        })}
        managedGoogleAds={async () => ({ state: null, error: null })}
        compose={() => {}}
        connect={async () => ({ url: null, error: null })}
        connectAds={async () => ({ url: null, error: null })}
        openNewsletter={() => {}}
        openSeo={() => {}}
        connectMeasurement={async () => ({ url: null, error: null })}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("Managed Google Ads");
    expect(html).toContain("Google Ads");
    expect(html).toMatch(/Meta ads[\s\S]*Connect/);
  });

  it("shows the mailing list size and opens Newsletter", () => {
    const channels = (mailingListSize: number) =>
      renderToStaticMarkup(
        <ChannelsPage
          overview={overview({ mailingListSize })}
          compose={() => {}}
          connect={async () => ({ url: null, error: null })}
          connectAds={async () => ({ url: null, error: null })}
          openNewsletter={() => {}}
          openSeo={() => {}}
          connectMeasurement={async () => ({ url: null, error: null })}
          onChange={() => {}}
        />,
      );
    expect(channels(0)).toContain("No list yet");
    expect(channels(0)).toContain("Open Newsletter");
    expect(channels(128)).toContain("128");
  });
});

describe("search ads", () => {
  type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
  const entry: Entry = {
    id: "ad-1",
    date: "2026-10-05",
    channel: "google_ads",
    format: "search",
    title: "Address check",
    status: "draft" as const,
    searchAd: {
      keywords: ["fixed wireless internet"],
      headlines: ["Fast internet", "No cable", "Check your address"],
      descriptions: ["Internet over the air.", "Check in a minute."],
      finalUrl: "https://rst.de/check",
    },
  };
  it("renders a Search preview in the initial Calendar HTML without linking out", () => {
    const plan = { ...strategy, calendar: [entry] };
    const html = renderToStaticMarkup(
      <CalendarPage
        overview={overview({ strategy: plan, approvedStrategy: plan })}
        drafts={noop.drafts}
        onAsk={async () => {}}
      />,
    );
    expect(html).toContain("Sponsored");
    expect(html).toContain("rst.de");
    expect(html).toContain("Fast internet | No cable");
    expect(html).toContain("Internet over the air.");
    expect(html).not.toContain('href="https://rst.de/check"');
  });

  const actions = {
    launchAd: async () => ({ overview: null, error: null }),
    setAdCampaignStatus: async () => ({ overview: null, error: null }),
  };
  const render = (patch: Partial<CmoOverview>, piece: Entry = entry) =>
    renderToStaticMarkup(
      <SearchAdControl
        entry={piece}
        overview={overview({
          viewerCanApprove: true,
          approvedStrategy: {
            ...strategy,
            ads: { monthly: 300, currency: "EUR", expect: "", without: "" },
          },
          ...patch,
        })}
        actions={actions}
        onChange={() => {}}
      />,
    );

  it("lets an owner launch once Google Ads is connected", () => {
    expect(render({ adProviders: ["google_ads"] })).toContain("Launch ad");
    expect(render({ adProviders: [] })).toContain(
      "Set up Google ads in Channels",
    );
  });

  it("keeps the ad readable without offering to spend an unapproved budget", () => {
    const html = render({
      adProviders: ["google_ads"],
      approvedStrategy: null,
    });
    expect(html).toContain("Internet over the air.");
    expect(html).not.toContain("Launch ad");
  });

  it("offers pause once launched", () => {
    const html = render(
      { adProviders: ["google_ads"] },
      {
        ...entry,
        adCampaign: {
          accountId: "00000000-0000-4000-8000-000000000001",
          campaignId: "1",
        },
      },
    );
    expect(html).toContain("Saved in Google Ads");
    expect(html).toContain("Pause");
  });
});

describe("strategy versions", () => {
  const versions = (viewerCanApprove: boolean) => {
    const { strategyVersion: draft } = cmoStrategyVersion(
      null,
      new Date("2026-10-08T09:00:00Z"),
    );
    const { strategyVersion: approved } = cmoStrategyVersion(
      new Date("2026-10-02T09:00:00Z"),
    );
    return overview({
      viewerCanApprove,
      strategyVersion: draft,
      strategyVersions: [draft!, { ...approved!, id: "strategy-0" }],
    });
  };

  it("lists every version and lets an owner go back to an earlier one", () => {
    const html = renderToStaticMarkup(
      <StrategyVersions overview={versions(true)} onApprove={async () => {}} />,
    );
    expect(html).toContain("Newest");
    expect(html).toContain("Version 1");
    expect(html).toContain("Approved");
    expect(html).not.toContain("Go back to this version");
    // The newest, waiting, version is approved from here too.
    expect(html).toContain("Approve this version");

    const older = renderToStaticMarkup(
      <StrategyVersions
        overview={overview({
          strategyVersions: [
            cmoStrategyVersion(new Date()).strategyVersion!,
            { ...cmoStrategyVersion(null).strategyVersion!, id: "strategy-0" },
          ],
        })}
        onApprove={async () => {}}
      />,
    );
    expect(older).toContain("Go back to this version");
  });

  it("shows a member who cannot approve the versions without the button", () => {
    const html = renderToStaticMarkup(
      <StrategyVersions
        overview={overview({
          viewerCanApprove: false,
          strategyVersions: [
            cmoStrategyVersion(new Date()).strategyVersion!,
            { ...cmoStrategyVersion(null).strategyVersion!, id: "strategy-0" },
          ],
        })}
        onApprove={async () => {}}
      />,
    );
    expect(html).toContain("Draft");
    expect(html).not.toContain("Go back to this version");
  });

  it("shows nothing while there is only one version", () => {
    expect(
      renderToStaticMarkup(<StrategyVersions overview={overview()} />),
    ).toBe("");
  });
});

describe("renderInline", () => {
  const web = "https://app.sokosumi.com";

  it("turns **bold** into strong text and leaves the rest", () => {
    const html = renderToStaticMarkup(
      <p>{renderInline("I'm **Cuso**, your CMO. 2 * 3 stays.", web)}</p>,
    );
    expect(html).toBe(
      "<p>I&#x27;m <strong>Cuso</strong>, your CMO. 2 * 3 stays.</p>",
    );
  });

  it("never opens Sokosumi, whatever Core or Cuso linked", () => {
    const html = renderToStaticMarkup(
      <p>
        {renderInline(
          [
            "Started image ([Open in Content Studio](/studio?projectId=p1)).",
            "Updated social post ([Open post](/social?projectId=p1&postId=s1)).",
            "Updated social post (3×): ([Open post](/social?projectId=p1&postId=s1)), ([Open post](/social?projectId=p1&postId=s2)), ([Open post](/social?projectId=p1&postId=s3)).",
            "Created task [Launch](/tasks/t1) → Elena.",
            "Uploaded file [hero.png](/drive/files/f1).",
            "Die Grafik: [Fee Clarity](https://sokosumi.com/drive/files/f2).",
            `It is [here](${web}/projects/p1) and live on [x.com](https://x.com/acme).`,
          ].join("\n"),
          web,
        )}
      </p>,
    );
    expect(html).toBe(
      [
        "<p>Started image.",
        "Updated social post.",
        "Updated social post (3×).",
        "Created task Launch → Elena.",
        "Uploaded file hero.png.",
        "Die Grafik: Fee Clarity.",
        'It is here and live on <a href="https://x.com/acme" target="_blank" rel="noreferrer">x.com</a>.</p>',
      ].join("\n"),
    );
  });

  it("opens a link that sits inside bold words", () => {
    const html = renderToStaticMarkup(
      <p>
        {renderInline(
          "**Tue, Dec 8 at [TOG Open House](https://www.meetup.com/tog/), Dublin 12.** A drop-in.",
          web,
        )}
      </p>,
    );
    expect(html).toBe(
      '<p><strong>Tue, Dec 8 at <a href="https://www.meetup.com/tog/" target="_blank" rel="noreferrer">TOG Open House</a>, Dublin 12.</strong> A drop-in.</p>',
    );
  });

  it("drops links that are not web links", () => {
    const html = renderToStaticMarkup(
      <p>{renderInline("[click](javascript:alert(1))", web)}</p>,
    );
    expect(html).not.toContain("href");
  });
});

describe("start over", () => {
  it("names the way back to the website form", () => {
    const html = renderToStaticMarkup(
      <StartOver
        className="button"
        label="Use another website"
        startOver={async () => null}
        subscribed={false}
      />,
    );
    expect(html).toContain("Use another website");
  });
});

describe("calendar", () => {
  it("shows every piece as a card by week, with its words and state", () => {
    const html = renderToStaticMarkup(
      <CalendarPage
        overview={overview()}
        drafts={noop.drafts}
        onAsk={async () => {}}
      />,
    );
    const live = strategy.calendar.filter(
      (entry) => entry.status !== "skipped",
    );
    for (const entry of live) expect(html).toContain(entry.title);
    expect(html).toContain("Week 1");
    // The month's total is the page title's; the line under it says how far it is.
    expect(html).toMatch(/class="note num">\d+ ready/);
    expect(html).toContain('aria-pressed="true"');
    // Where a post stands is words, not a pill that looks like a button.
    expect(html).toContain('class="state"');
    expect(html).not.toContain('class="tag');
    // Every card leads with the same box, so each row is even.
    expect(html.split('class="cal-thumb').length - 1).toBe(live.length);
  });
});

describe("CMO's own words", () => {
  /**
   * The owner works with Cuso in CMO.xyz, so no screen names Sokosumi. Every
   * `.tsx` file is a screen or a part of one; comments carry no copy.
   */
  it("never name Sokosumi on a screen", () => {
    const src = join(import.meta.dirname, "..");
    const named = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
      .filter((file) =>
        /sokosumi(?![\w/-])/i.test(
          readFileSync(join(src, file), "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/^\s*\/\/.*$/gm, ""),
        ),
      );
    expect(named).toEqual([]);
  });
});
