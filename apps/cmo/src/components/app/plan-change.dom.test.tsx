// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { cmoBilling, cmoOverview, cmoPlans } from "../../test-fixtures/cmo";
import { CmoApp, type CmoAppActions } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

/**
 * Settings after a plan change (ADR 0068): Core has written Polar's answer
 * when the change returns, and the upgrade's credits follow with Polar's paid
 * order, so the card shows both without a reload.
 */

// The app's pages load on their own chunks; here they are in before the first
// render, and warm, so a page shows in the same pass.
vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.scrollTo = vi.fn();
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

const text = () => container.textContent ?? "";
const buttons = () => [...container.querySelectorAll("button")];
const press = (label: string) =>
  act(async () => {
    const found = buttons().find((element) => element.textContent === label);
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
  });

/** A monthly subscription at this tier with these credits. */
function subscribed(
  billing: Partial<CmoOverview["billing"]>,
  patch: Partial<CmoOverview> = {},
): CmoOverview {
  return cmoOverview({
    ...patch,
    billing: cmoBilling({
      tier: "starter",
      interval: "month",
      status: "active",
      periodEnd: new Date("2027-01-13T10:00:00.000Z"),
      availableCredits: 10_000,
      ...billing,
    }),
  });
}

function render(
  overview: CmoOverview,
  actions: Partial<CmoAppActions>,
  plans: typeof cmoPlans | null = cmoPlans,
) {
  const none = async () => ({ url: null, error: null });
  const same = async () => overview;
  const result = async () => ({ overview, error: null });
  return act(async () =>
    root.render(
      <CmoApp
        overview={overview}
        messages={[]}
        name="Ada"
        email="ada@acme.io"
        initialView="settings"
        plans={plans}
        actions={{
          loadApp: async () => ({ overview, messages: [], work: [] }),
          loadChatWorkText: async () => null,
          loadChatWorkTable: async () => null,
          sendMessage: async () => null,
          skipSubscription: async () => ({ error: null }),
          loadSeo: async () => null,
          searchKeywords: async () => ({ search: null, error: null }),
          setSeoSuggestionStatus: async () => null,
          setSiteBuilder: async () => null,
          sendSeoChangesToBuilder: async () => null,
          markLandingPageLive: async () => ({ note: null, error: null }),
          askCusoForArticles: async () => null,
          loadPieceText: async () => null,
          approveStrategy: same,
          requestStrategy: result,
          setAdBudget: result,
          revertUpdate: same,
          saveBrandBrain: same,
          retryLearning: result,
          pauseEntry: same,
          approveDraft: result,
          readTikTokCreator: async () => ({ creator: null, error: null }),
          declineDraft: result,
          editDraft: result,
          pictures: {
            loadPictures: async () => ({
              groups: [],
              networks: [],
              months: [],
            }),
          },
          competitors: {
            loadCompetitors: async () => null,
            addCompetitor: async () => ({ competitors: null, error: null }),
            updateCompetitor: async () => ({ competitors: null, error: null }),
            removeCompetitor: async () => ({ competitors: null, error: null }),
            addMoveToStrategy: async () => ({ competitors: null, error: null }),
          },
          trends: {
            loadWatchlist: async () => ({ watchlist: null, error: null }),
            discoverSources: async () => ({ result: null, error: null }),
            addSource: async () => ({
              source: null,
              watchlist: null,
              error: null,
            }),
            removeSource: async () => ({ removedId: null, error: null }),
            loadBreakouts: async () => ({ data: null, error: null }),
            loadPost: async () => ({ post: null, error: null }),
            refresh: async () => ({ summary: null, error: null }),
          },
          connectChannel: none,
          connectMeasurement: none,
          connectAds: none,
          launchAd: result,
          setAdCampaignStatus: result,
          loadAdCampaigns: async () => [],
          startOver: async () => null,
          setTimeZone: async () => null,
          setEmailAsks: async () => null,
          setRecoveryEmails: async () => null,
          markUpgradeSeen: async () => undefined,
          startTopUp: none,
          subscribe: none,
          changePlan: async () => ({ change: null, error: null }),
          openPortal: none,
          signOut: async () => {},
          ...actions,
        }}
      />,
    ),
  );
}

it("keeps the portal usable and retries unavailable prices in place", async () => {
  const loadPlans = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(cmoPlans);
  await render(subscribed({}), { loadPlans }, null);
  expect(text()).toContain("Manage billing");
  expect(text()).toContain("We couldn’t load plan prices.");
  expect(text()).not.toContain("Move to Growth");
  await press("Retry prices");
  expect(text()).toContain("Retry prices");
  await press("Retry prices");
  expect(text()).not.toContain("Retry prices");
  expect(text()).toContain("Move to Growth");
});

it("shows the upgraded plan at once and its credits once Polar's order lands", async () => {
  // What Core holds: the tier once the change returns, the credits later.
  let core = subscribed({});
  await render(core, {
    loadApp: async () => ({ overview: core, messages: [], work: [] }),
    changePlan: async () => {
      core = subscribed({ tier: "growth" });
      return { change: "upgrade", error: null };
    },
  });

  await press("Move to Growth");
  await press("Upgrade now");

  expect(text()).toContain("Moved to Growth.");
  // Growth is the plan now: the card offers the other two.
  expect(text()).toContain("Move to Starter");
  expect(text()).not.toContain("Move to Growth");

  core = subscribed({ tier: "growth", availableCredits: 17_500 });
  await act(async () => vi.advanceTimersByTimeAsync(5_000));

  expect(text()).toContain("17,500");
});

it("shows a scheduled downgrade as soon as the change returns", async () => {
  let core = subscribed({ tier: "growth" });
  await render(core, {
    loadApp: async () => ({ overview: core, messages: [], work: [] }),
    changePlan: async () => {
      core = subscribed({ tier: "growth", pendingTier: "starter" });
      return { change: "downgrade", error: null };
    },
  });

  await press("Move to Starter");
  await press("Downgrade");

  expect(text()).toContain("Moves to Starter on 13 January 2027.");
  expect(text()).toContain("Keep my plan");
});
