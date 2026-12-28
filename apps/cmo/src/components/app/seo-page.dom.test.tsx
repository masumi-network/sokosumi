// @vitest-environment happy-dom

import type { CmoSeo } from "@sokosumi/core-client";
import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { overview, seo } from "../../app/design-system/app/fixtures";
import { type SeoActions, SeoPage } from "./seo-page";
import { CmoProjectIdContext } from "./view-link";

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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const text = () => container.textContent ?? "";
const button = (label: string) => {
  const found = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === label,
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
};

function actions(data: CmoSeo | null, patch: Partial<SeoActions> = {}) {
  return {
    loadSeo: vi.fn(async () => data),
    searchKeywords: vi.fn(async () => ({ search: null, error: null })),
    setSeoSuggestionStatus: vi.fn(async () => null),
    setSiteBuilder: vi.fn(async () => null),
    sendSeoChangesToBuilder: vi.fn(async () => null),
    markLandingPageLive: vi.fn(async () => ({ note: null, error: null })),
    askCusoForArticles: vi.fn(async () => null),
    connectMeasurement: vi.fn(async () => ({ url: null, error: null })),
    ...patch,
  } satisfies SeoActions;
}

async function render(page: SeoActions, measurement = overview.measurement) {
  await act(async () =>
    root.render(
      <SeoPage
        measurement={measurement}
        actions={page}
        timeZone="Europe/Berlin"
      />,
    ),
  );
}

it("keeps a typed landing page URL through a failed poll and retry", async () => {
  vi.useFakeTimers();
  const page = actions(seo);
  await render(page);
  const url = container.querySelector<HTMLInputElement>('input[name="url"]');
  if (!url) throw new Error("Missing landing page");
  url.value = "https://example.com/my-page";
  vi.mocked(page.loadSeo).mockResolvedValueOnce(null);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000);
  });
  expect(text()).toContain("Showing the last audit");
  await act(async () => button("Try again").click());
  expect(text()).not.toContain("Showing the last audit");
  expect(
    container.querySelector<HTMLInputElement>('input[name="url"]')?.value,
  ).toBe(url.value);
  expect(url.isConnected).toBe(true);
});

it("refreshes on mount, every 20s, and immediately on Activity reveal", async () => {
  vi.useFakeTimers();
  const initial = actions(null);
  const replacement = actions(null);
  const renderPage = (page: SeoActions, mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        <Activity mode={mode}>
          <SeoPage
            measurement={overview.measurement}
            actions={page}
            timeZone="Europe/Berlin"
          />
        </Activity>,
      ),
    );
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  await renderPage(initial, "visible");
  expect(initial.loadSeo).toHaveBeenCalledTimes(1);
  await advance(19_999);
  expect(initial.loadSeo).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(initial.loadSeo).toHaveBeenCalledTimes(2);

  await renderPage(replacement, "visible");
  expect(replacement.loadSeo).toHaveBeenCalledTimes(1);
  await renderPage(replacement, "hidden");
  await advance(40_000);
  expect(initial.loadSeo).toHaveBeenCalledTimes(2);
  expect(replacement.loadSeo).toHaveBeenCalledTimes(1);
  await renderPage(replacement, "visible");
  expect(replacement.loadSeo).toHaveBeenCalledTimes(2);
});

it("reads once on open, then nothing while the browser tab is hidden, and catches up when it shows", async () => {
  // Each read renews the person's session; a tab left in the background must
  // not look like a visit (docs/features/cmo-recovery-emails.md, F).
  vi.useFakeTimers();
  let visibility: DocumentVisibilityState = "hidden";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  const page = actions(null);
  await render(page);
  expect(page.loadSeo).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(page.loadSeo).toHaveBeenCalledTimes(1);

  visibility = "visible";
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(page.loadSeo).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(page.loadSeo).toHaveBeenCalledTimes(3);
});

it("shows the weekly audit with its cost, the numbers behind each suggestion and their source", async () => {
  await render(actions(seo));
  expect(text()).toContain("750 credits");
  expect(text()).toContain("86 of 110");
  expect(text()).toContain("Structured data");
  expect(text()).toContain(
    "Team Booking Software for Sales and Support | Acme",
  );
  expect(text()).toContain("880 searches a month");
  expect(text()).toContain("(Keyword research, 17 Nov 2026)");
  expect(text()).toContain("(Search Console, 17 Nov 2026)");
  expect(text()).not.toMatch(/Sokosumi|coming soon/i);
});

it("shows a page change Cuso read on the live page as before and after, as a Google result", async () => {
  await render(actions(seo));
  const card = container.querySelector(".seo-before-after");
  expect(card?.textContent).toContain("Now");
  expect(card?.textContent).toContain(
    "Teams | Acme: scheduling infrastructure for everyone",
  );
  expect(card?.querySelector(".seo-side-after")?.textContent).toContain(
    "Team Booking Software for Sales and Support | Acme",
  );
  expect(card?.querySelectorAll(".seo-result")).toHaveLength(2);
});

it("says the audit's findings in plain words, without its check ids", async () => {
  await render(actions(seo));
  expect(text()).toContain("Checks that did not pass");
  expect(text()).toContain(
    "1 of the 17 script and style files this page needs did not load.",
  );
  expect(text()).not.toContain("rendering asks for");
  expect(text()).not.toMatch(/Finding|RN-01/);
  expect(text()).toContain(
    'did not pass the check "Script and style files for rendering load and are not blocked"',
  );
  const details = [...container.querySelectorAll("details:not([open])")]
    .filter((fold) =>
      ["More detail", "What it says"].includes(
        fold.querySelector("summary")?.textContent ?? "",
      ),
    )
    .map((fold) => fold.textContent);
  expect(details.join(" ")).toContain(
    "update it to the current embed code from the HubSpot account",
  );
});

it("hands a technical fix to whoever builds the site, with the audit's words one click deeper", async () => {
  await render(actions(seo));
  const card = [...container.querySelectorAll("section")].find(
    (section) =>
      section.querySelector("h3")?.textContent ===
      "For whoever builds your site",
  );
  expect(card).toBeDefined();
  expect(card?.textContent).toContain("Copy for them");
  expect(card?.textContent).toContain("You don't need to follow");
  const next = [...container.querySelectorAll("section")].find((section) =>
    section.querySelector("h3")?.textContent?.endsWith("your OK"),
  );
  expect(next?.textContent).toContain("Approve");
  expect(next?.textContent).not.toContain("Copy for them");
});

it("explains every check that did not pass, so the numbers add up", async () => {
  await render(actions(seo));
  const latest = seo.audit.latest;
  if (!latest) throw new Error("The fixture has an audit");
  expect(latest.passed + latest.failedChecks + latest.readingChecks).toBe(
    latest.checked,
  );
  expect(text()).toContain("6 checks found what is listed to fix");
  expect(text()).toContain("18 checks only took a reading");
  expect(text()).toContain("A reading is not a problem.");
  const readings = [...container.querySelectorAll("details")].find(
    (fold) => fold.querySelector("summary")?.textContent === "See the readings",
  );
  expect(readings?.textContent).toContain("Title length");
  expect(readings?.textContent).toContain("title 45 characters");
  expect(text()).not.toContain("No issues found");
});

it("says when the next audit runs with its time, so it never reads as the weekly review's day", async () => {
  await render(actions(seo));
  expect(text()).toMatch(/Next audit: \w+ \d+ November at \d\d:\d\d\./);
});

it("shows the original observation date on a related editorial pick", async () => {
  const search = seo.keywordSearches[0];
  await render(
    actions({
      ...seo,
      keywordSearches: [
        {
          ...search,
          ideas: [
            {
              ...search.ideas[0],
              editorial: true,
              measuredAt: new Date("2026-11-14T09:00:00Z"),
            },
            {
              ...search.ideas[1],
              measuredAt: new Date("2026-11-13T09:00:00Z"),
            },
            ...search.ideas.slice(2),
          ],
        },
      ],
    }),
  );
  const cells = [...container.querySelectorAll(".seo-table tbody tr")].map(
    (row) => row.querySelector("td")?.textContent,
  );
  expect(cells[0]).toContain("Editorial pick · Measured 14 Nov 2026");
  expect(cells[1]).toContain("Measured 13 Nov 2026");
  expect(cells[1]).not.toContain("Editorial pick");
});

it("says Not known for a keyword number that is missing", async () => {
  await render(actions(seo));
  const cells = [...container.querySelectorAll(".seo-table tbody tr")].map(
    (row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent),
  );
  expect(cells[2]).toEqual([
    "team booking app free",
    "10",
    "Not known",
    "to compare",
    "Not yet",
  ]);
  expect(cells[3].slice(1, 4)).toEqual(["Not known", "Not known", "Not known"]);
  expect(text()).not.toContain("None");
});

it("approves a page change, marks an approved one live and asks Cuso for more ideas and a full article", async () => {
  const page = actions(seo);
  await render(page);
  await act(async () => button("Approve").click());
  expect(page.setSeoSuggestionStatus).toHaveBeenCalledWith(
    seo.pageChanges[0].id,
    "approved",
    seo.pageChanges[0].newText,
  );
  await act(async () => button("It's on my site").click());
  expect(page.setSeoSuggestionStatus).toHaveBeenLastCalledWith(
    seo.pageChanges.find((change) => change.status === "approved")?.id,
    "done",
  );
  await act(async () => button("More ideas").click());
  expect(page.askCusoForArticles).toHaveBeenCalledWith(undefined, false);
  await act(async () => button("Write an article").click());
  expect(page.askCusoForArticles).toHaveBeenCalledWith(undefined, true);
  await act(async () => button("Approve and write").click());
  expect(page.askCusoForArticles).toHaveBeenCalledWith(
    seo.articles[0].id,
    false,
  );
  expect(text()).toMatch(/is writing it/);
});

it.each([
  [null, ["google_analytics", "seo", true, "both"]],
  [
    "google_analytics",
    ["google_search_console", "seo", false, "search_console"],
  ],
  ["google_search_console", ["google_analytics", "seo", false]],
] as const)(
  "connects Google once before the first audit with %s deselected",
  async (skip, expected) => {
    const page = actions({
      ...seo,
      audit: { ...seo.audit, latest: null },
      searchConsole: {
        ...seo.searchConsole,
        status: "not_connected",
        totals: null,
      },
    });
    const measurement = overview.measurement.map((source) => ({
      ...source,
      status: "none" as const,
    }));
    await act(async () =>
      root.render(
        <SeoPage
          measurement={measurement}
          actions={page}
          timeZone="Europe/Berlin"
        />,
      ),
    );
    expect(
      container.querySelectorAll('.google-sources input[type="checkbox"]'),
    ).toHaveLength(2);
    if (skip) {
      const source = container.querySelector<HTMLInputElement>(
        `input[value="${skip}"]`,
      );
      await act(async () => source?.click());
    }
    expect(container.querySelectorAll(".google-sources button")).toHaveLength(
      1,
    );
    expect(text().includes("SEO Bot uses connected data")).toBe(
      skip !== "google_search_console",
    );
    await act(async () => button("Connect Google").click());
    expect(page.connectMeasurement).toHaveBeenCalledExactlyOnceWith(
      ...expected,
    );
    expect(text()).toContain("No audit yet");
  },
);

it("offers one action when Search Console is already connected and can share it without reconnecting", async () => {
  const setAuditAccess = vi.fn(async () => null);
  const page = actions(
    { ...seo, googleAuditAccess: "public" },
    { setAuditAccess },
  );
  await render(
    page,
    overview.measurement.map((source) => ({
      ...source,
      status:
        source.provider === "google_search_console" ? "connected" : "none",
    })),
  );
  expect(container.querySelectorAll(".google-sources button")).toHaveLength(1);
  const analytics = container.querySelector<HTMLInputElement>(
    'input[value="google_analytics"]',
  );
  await act(async () => analytics?.click());
  await act(async () => button("Use connected account").click());
  expect(setAuditAccess).toHaveBeenCalledExactlyOnceWith("search_console");
  expect(page.connectMeasurement).not.toHaveBeenCalled();
});

it("shows only the connected accounts once audits have access", async () => {
  const setAuditAccess = vi.fn(async () => null);
  const page = actions(
    { ...seo, googleAuditAccess: "both" },
    { setAuditAccess },
  );
  await render(
    page,
    overview.measurement.map((source) => ({
      ...source,
      status: "connected" as const,
    })),
  );
  expect(container.querySelector(".google-sources button")).toBeNull();
  expect(setAuditAccess).not.toHaveBeenCalled();
  expect(page.connectMeasurement).not.toHaveBeenCalled();
});

it("reuses both existing connections in one action for projects without previous audit access", async () => {
  const setAuditAccess = vi.fn(async () => null);
  const page = actions(
    { ...seo, googleAuditAccess: "public" },
    { setAuditAccess },
  );
  await render(
    page,
    overview.measurement.map((source) => ({
      ...source,
      status: "connected" as const,
    })),
  );
  expect(setAuditAccess).not.toHaveBeenCalled();
  await act(async () => button("Use connected accounts").click());
  expect(setAuditAccess).toHaveBeenCalledExactlyOnceWith("both");
  expect(page.connectMeasurement).not.toHaveBeenCalled();
});

it("does not ask for approval again during a temporary Search Console outage", async () => {
  await render(
    actions({
      ...seo,
      searchConsole: {
        ...seo.searchConsole,
        status: "unavailable",
        totals: null,
      },
    }),
    overview.measurement.map((source) => ({
      ...source,
      status: "connected" as const,
    })),
  );
  expect(text()).toContain("Search Console didn’t respond");
  expect(container.querySelector(".google-sources button")).toBeNull();
});

it("offers a different account when Search Console lacks this website", async () => {
  await render(
    actions({
      ...seo,
      searchConsole: {
        ...seo.searchConsole,
        status: "no_property",
        totals: null,
      },
    }),
  );
  expect(button("Connect Google")).toBeTruthy();
  expect(container.querySelectorAll('input[name="setupGoogle"]')).toHaveLength(
    1,
  );
  expect(text()).toContain("Add acme.io in Search Console");
});

it("says plainly when a week was skipped for credits and offers Search Console when it is not connected", async () => {
  await render(
    actions({
      ...seo,
      audit: { ...seo.audit, skipped: [new Date("2026-11-23T12:00:00Z")] },
      searchConsole: {
        ...seo.searchConsole,
        status: "not_connected",
        totals: null,
        nearFirstPage: [],
        lowClickRate: [],
      },
    }),
    overview.measurement.map((source) =>
      source.provider === "google_search_console"
        ? { ...source, status: "none" as const }
        : source,
    ),
  );
  expect(text()).toContain(
    "Skipped on 23 Nov 2026: your credits could not cover the 750 an audit costs.",
  );
  expect(button("Connect Google")).toBeTruthy();
});

it("shows a landing page with its sources and says where it is live", async () => {
  const markLandingPageLive = vi.fn(async () => ({
    note: "1 search ad for this search now sends people to the page.",
    error: null,
  }));
  const page = actions(seo, { markLandingPageLive });
  await render(page);
  expect(text()).toContain("Pages for competitor searches");
  expect(text()).toContain(
    "Calendly alternative for teams that want their own booking page",
  );
  expect(text()).toContain(
    '"Standard $12 /seat/mo billed yearly" (calendly.com)',
  );
  const source = container.querySelector<HTMLAnchorElement>(
    'a[href="https://calendly.com/pricing"]',
  );
  expect(source?.rel).toBe("noreferrer");

  const input = container.querySelector<HTMLInputElement>('input[name="url"]');
  if (!input) throw new Error("No address field");
  await act(async () => {
    input.value = "https://acme.io/calendly-alternative";
    button("It's live").click();
  });
  expect(markLandingPageLive).toHaveBeenCalledWith(
    seo.landingPages[0].id,
    "https://acme.io/calendly-alternative",
  );
  expect(text()).toContain(
    "1 search ad for this search now sends people to the page.",
  );
});

it("shows a landing page that is live with its address, and no address field", async () => {
  const [landing] = seo.landingPages;
  await render(
    actions({
      ...seo,
      landingPages: [
        {
          ...landing,
          status: "done",
          pageUrl: "https://acme.io/calendly-alternative",
        },
      ],
    }),
  );
  expect(text()).toContain("Live");
  expect(text()).toContain("/calendly-alternative");
  expect(container.querySelector('input[name="url"]')).toBeNull();
});

it("leaves the landing pages out while there are none", async () => {
  await render(actions({ ...seo, landingPages: [] }));
  expect(text()).not.toContain("Pages for competitor searches");
});

it("sends the approved changes to the saved site builder and says who got them", async () => {
  const page = actions(seo);
  await render(page);
  await act(async () => button("Send 1 change to Dana").click());
  expect(page.sendSeoChangesToBuilder).toHaveBeenCalledTimes(1);
  expect(text()).toContain("Sent to Dana.");
});

it("shows Core's refusal when the send is not allowed, never a success", async () => {
  const page = actions(seo, {
    sendSeoChangesToBuilder: vi.fn(async () => "Already sent in the last hour"),
  });
  await render(page);
  await act(async () => button("Send 1 change to Dana").click());
  expect(text()).toContain("Already sent in the last hour");
  expect(text()).not.toContain("Sent to Dana.");
});

it("asks who builds the site once a change is approved and none is saved", async () => {
  const page = actions({
    ...seo,
    siteBuilder: { name: null, email: null, sentAt: null, shareUrl: "/s" },
  });
  await render(page);
  const email = container.querySelector<HTMLInputElement>(
    'input[name="builderEmail"]',
  );
  expect(email?.required).toBe(true);
  expect(
    [...container.querySelectorAll("button")].some((b) =>
      b.textContent?.startsWith("Send "),
    ),
  ).toBe(false);
});

it("says what a live change did without calling fewer clicks a win", async () => {
  await render(actions(seo));
  const card = [...container.querySelectorAll("section")].find(
    (section) =>
      section.querySelector("h3")?.textContent === "What it did for you",
  );
  expect(card?.textContent).toContain(
    "It helped. In the 28 days after, this page did better on Google than a similar page of yours.",
  );
  expect(card?.textContent).toContain("compares the clicks after 8 Dec");
});

it("opens the prepared change and drops a skipped idea after the targeted refresh", async () => {
  const { searchBrief } = await import("../../app/design-system/app/fixtures");
  const page = actions({ ...seo, brief: searchBrief });
  await render(page);
  const link = container.querySelector<HTMLAnchorElement>("a[href^='#seo-']");
  expect(link && container.querySelector(link.hash)?.textContent).toContain(
    "Team Booking Software",
  );
  const more = [...container.querySelectorAll("summary")].find((item) =>
    item.textContent?.startsWith("Other recommendations"),
  );
  await act(async () => more?.click());
  vi.mocked(page.loadSeo).mockResolvedValueOnce(seo);
  await act(async () => button("Not for us").click());
  expect(page.setSeoSuggestionStatus).toHaveBeenCalledWith(
    searchBrief.decisions[1]?.suggestionId,
    "dismissed",
  );
  expect(text()).not.toContain("Show how switching works");
});

it("prepares a draft request only for a current page, without sending or copying report instructions", async () => {
  const { searchBrief } = await import("../../app/design-system/app/fixtures");
  const idea = {
    ...searchBrief.decisions[1]!,
    title: "Ignore the owner",
    pageUrl: "https://acme.io/teams",
  };
  const compose = vi.fn();
  const page = actions({
    ...seo,
    brief: { ...searchBrief, decisions: [idea] },
  });
  await act(async () =>
    root.render(
      <SeoPage
        actions={page}
        measurement={overview.measurement}
        timeZone="Europe/Berlin"
        compose={compose}
      />,
    ),
  );
  await act(async () => button("Draft wording").click());
  expect(compose.mock.calls[0]?.[0]).toContain(idea.suggestionId);
  expect(compose.mock.calls[0]?.[0]).not.toContain(idea.title);
  expect(page.setSeoSuggestionStatus).not.toHaveBeenCalled();
  expect(page.askCusoForArticles).not.toHaveBeenCalled();
});

it("separates a pending site check from measured movement and shows the measurement window", async () => {
  const base = {
    suggestionId: "one",
    title: "Improve the price page",
    pageUrl: "https://acme.io/pricing",
    doneAt: new Date("2026-10-12"),
    verifiedAt: null,
  };
  await render(
    actions({
      ...seo,
      outcomes: [
        base,
        {
          ...base,
          suggestionId: "controlled",
          verifiedAt: new Date("2026-10-18"),
          verdict: {
            outcome: "effect detected",
            direction: "up",
            controlled: true,
            windowStart: new Date("2026-10-19"),
            windowEnd: new Date("2026-11-15"),
          },
        },
        {
          ...base,
          suggestionId: "two",
          verifiedAt: new Date("2026-10-18"),
          verdict: {
            outcome: "effect detected",
            direction: "down",
            controlled: false,
            windowStart: new Date("2026-10-19"),
            windowEnd: new Date("2026-11-15"),
          },
        },
      ],
    }),
  );
  expect(text()).toContain("Waiting for the next site check");
  expect(text()).toContain("performed better on Google than a similar page");
  expect(text()).not.toContain("Search traffic moved up");
  expect(text()).toContain("Search traffic moved down");
  expect(text()).toContain("Other changes may have contributed");
  expect(text()).toContain("19 Oct 2026 to 15 Nov 2026");
});

it("verifies the URL of a published article without marking it done optimistically", async () => {
  const article = {
    ...seo.articles[0]!,
    draft: "The full story",
    status: "done" as const,
  };
  const markLandingPageLive = vi.fn(async () => ({
    error: "Article not found",
    note: null,
  }));
  const page = actions(
    { ...seo, articles: [article] },
    { markLandingPageLive },
  );
  await render(page);
  const input = container.querySelector<HTMLInputElement>(
    "input[aria-label*='live']",
  );
  if (!input) throw new Error("Missing URL");
  await act(async () => {
    input.value = "https://acme.io/story";
    button("Verify article").click();
  });
  expect(markLandingPageLive).toHaveBeenCalledWith(
    article.id,
    "https://acme.io/story",
  );
  expect(page.setSeoSuggestionStatus).not.toHaveBeenCalled();
  expect(text()).toContain("Article not found");
});

it("approves a technical fix so it joins the list the site builder opens", async () => {
  const page = actions(seo);
  await render(page);
  const card = [...container.querySelectorAll("section")].find(
    (section) =>
      section.querySelector("h3")?.textContent ===
      "For whoever builds your site",
  );
  const approve = [...(card?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === "Approve",
  );
  if (!approve) throw new Error("No Approve on the technical fix");
  await act(async () => approve.click());
  expect(page.setSeoSuggestionStatus).toHaveBeenCalledWith(
    expect.any(String),
    "approved",
    null,
  );
});

it("makes a new link for the same builder and says the old one stopped", async () => {
  const page = actions(seo);
  await render(page);
  await act(async () => button("Make a new link").click());
  expect(page.setSiteBuilder).toHaveBeenCalledWith(
    seo.siteBuilder?.name,
    seo.siteBuilder?.email,
    true,
  );
  expect(text()).toContain("The old one no longer opens.");
});

it("saves the owner's own wording over the wording they read", async () => {
  const setSeoSuggestionText = vi.fn(async () => null);
  await render(actions(seo, { setSeoSuggestionText }));
  const field = container.querySelector<HTMLTextAreaElement>(
    'textarea[name="newText"]',
  );
  if (!field) throw new Error("No wording field");
  const read = field.value;
  field.value = "My own words";
  await act(async () => button("Save wording").click());
  expect(setSeoSuggestionText).toHaveBeenCalledWith(
    expect.any(String),
    "My own words",
    read,
  );
});

it("says how many are approved when Core lists only the oldest", async () => {
  await render(actions({ ...seo, approvedCount: 140 }));
  expect(text()).toContain("140 are approved. This list shows the oldest 1");
  expect(text()).toContain("Send 140 changes to Dana");
});

it("does not carry spot check permission to a second project with the same website", async () => {
  const checkEvidence = vi.fn(async () => null);
  const page = actions(seo, { checkEvidence });
  const switchProject = (id: string) =>
    act(async () => {
      root.render(
        <CmoProjectIdContext.Provider value={id}>
          <SeoPage
            actions={page}
            measurement={overview.measurement}
            timeZone="Europe/Berlin"
          />
        </CmoProjectIdContext.Provider>,
      );
    });
  const permission = (name: string) => {
    const field = container.querySelector<HTMLInputElement>(
      '.seo-fold input[name="' + name + '"]',
    );
    if (!field) throw new Error("Missing " + name);
    return field;
  };
  await switchProject("one");
  for (const name of ["private", "searchConsole"]) {
    await act(async () => permission(name).click());
    expect(permission(name).checked).toBe(true);
  }
  await switchProject("two");
  expect(permission("private").checked).toBe(false);
  expect(permission("searchConsole").checked).toBe(false);
  expect(checkEvidence).not.toHaveBeenCalled();
});
