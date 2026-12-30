import type { ProjectSeoRunDiff } from "@sokosumi/core-client";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoRecheck } from "./seo-recheck";
import { SeoRunDiff } from "./seo-run-diff";
import { SeoRunDiffBaseline, SeoRunDiffCard } from "./seo-run-diff-card";

const issue = (rowId: string, device: "mobile" | null = null) => ({
  rowId,
  title: `Title of ${rowId}`,
  pageUrl: "https://example.com/pricing",
  device,
  severity: "major" as const,
});
const diff = (patch: Partial<ProjectSeoRunDiff>): ProjectSeoRunDiff => ({
  from: new Date("2026-11-01T09:00:00Z"),
  to: new Date("2026-11-08T09:00:00Z"),
  comparable: true,
  new: [],
  newCount: 0,
  fixed: [],
  fixedCount: 0,
  stillOpen: [],
  stillOpenCount: 0,
  notCheckedAgain: 0,
  notCheckedBefore: 0,
  numbers: { issues: { from: null, to: null }, moves: [], moveCount: 0 },
  ...patch,
});
const show = (value: ProjectSeoRunDiff, node = <SeoRunDiff diff={value} />) =>
  render(
    <NextIntlClientProvider
      locale="de"
      messages={german}
      timeZone="UTC"
      formats={createFormats("h23")}
    >
      <SeoResultMessagesProvider messages={english.App.Seo} hourCycle="h23">
        {node}
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );

it("lists new, fixed and still open issues under headings that carry the full counts", () => {
  show(
    diff({
      new: [issue("A", "mobile"), issue("B")],
      newCount: 9,
      stillOpen: [issue("C")],
      stillOpenCount: 1,
      notCheckedAgain: 2,
      notCheckedBefore: 1,
      numbers: { issues: { from: 3, to: 10 }, moves: [], moveCount: 0 },
    }),
  );
  expect(
    screen.getByRole("region", {
      name: "Since the check on Nov 1, 2026",
    }),
  ).toBeInTheDocument();
  expect(
    screen
      .getAllByRole("heading", { level: 4 })
      .map((node) => node.textContent),
  ).toEqual(["New (9)", "Fixed (0)", "Still failing (1)"]);
  const [added, open] = screen.getAllByRole("list");
  expect(within(added).getAllByRole("listitem")).toHaveLength(2);
  expect(within(added).getByText("/pricing (mobile)")).toBeInTheDocument();
  expect(within(open).getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByText("and 7 more")).toBeInTheDocument();
  expect(screen.getByText("None")).toBeInTheDocument();
  expect(
    screen.getByText("Failed page tests: 3 before, 10 now"),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/^2 earlier issues have no clear result in this check/),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/^1 open issue has no clear result in the earlier check/),
  ).toBeInTheDocument();
});

it.each(["market", "rulebook", "pages"] as const)(
  "shows why two checks are not compared instead of lists: %s",
  (reason) => {
    show(diff({ comparable: false, reason }));
    expect(
      screen.getByText(english.App.Seo.runDiff.notComparable[reason]),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 4 })).not.toBeInTheDocument();
  },
);

it("says beside the open card's counts that they cover some of the selected pages", () => {
  const value = diff({
    pages: { compared: 1, selected: 12 },
    fixed: [issue("A")],
    fixedCount: 1,
    numbers: { issues: { from: 2, to: 1 }, moves: [], moveCount: 0 },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  // Outside the closed fold, which repeats the line.
  expect(
    screen
      .getAllByText(/^Compared on 1 of 12 selected pages/)[0]
      .closest("details"),
  ).toBeNull();
});

it("says how many selected pages a comparison of some pages covers, above its lists", () => {
  show(
    diff({
      pages: { compared: 7, selected: 12 },
      new: [issue("A")],
      newCount: 1,
      numbers: { issues: { from: 0, to: 1 }, moves: [], moveCount: 0 },
    }),
  );
  expect(
    screen.getByText(/^Compared on 7 of 12 selected pages/),
  ).toBeInTheDocument();
  expect(screen.getByText("Title of A")).toBeInTheDocument();
});

it("names the day of the earlier check when the date arrives as JSON text", () => {
  show(diff({ from: "2026-11-21T18:46:23.491Z" as unknown as Date }));
  expect(
    screen.getByRole("region", { name: "Since the check on Nov 21, 2026" }),
  ).toBeTruthy();
});

it("names the page and the device of a ranking move, and counts the moves it does not list", () => {
  const move = (device: "mobile" | null, from: number, to: number) => ({
    keyword: "pricing",
    pageUrl: "https://example.com/pricing",
    device,
    from,
    to,
  });
  show(
    diff({
      numbers: {
        issues: { from: 0, to: 0 },
        moves: [move("mobile", 2, 10), move(null, 10, 2)],
        moveCount: 5,
      },
    }),
  );
  expect(
    screen.getByRole("heading", { level: 4, name: "Ranking moves (5)" }),
  ).toBeInTheDocument();
  const moves = within(screen.getAllByRole("list").at(-1)!)
    .getAllByRole("listitem")
    .map((node) => node.textContent);
  expect(moves).toEqual([
    "pricing: position 2 → 10 /pricing (mobile)",
    "pricing: position 10 → 2 /pricing",
  ]);
  expect(screen.getByText("and 3 more")).toBeInTheDocument();
});

it("shows no issue lists and no ranking moves between two checks that read only rankings and moved none", () => {
  show(diff({}));
  expect(screen.getByText("No ranking moves to show.")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 4 })).not.toBeInTheDocument();
});

it("shows the counts and the first new issues open on the Agent tab, and says which rules a rulebook change compares", () => {
  const value = diff({
    new: ["A", "B", "C", "D"].map((rowId) => issue(rowId)),
    newCount: 4,
    fixedCount: 2,
    rulebookChange: { compared: 40, other: 3 },
    notCheckedBefore: 1,
    numbers: { issues: { from: 2, to: 5 }, moves: [], moveCount: 0 },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  const card = screen.getByTestId("seo-agent-run-diff-card");
  // Test results, so they do not read as the count of the action list under the card.
  expect(
    within(card).getByRole("heading", {
      level: 4,
      name: "Test results since the check on Nov 1, 2026",
    }),
  ).toBeInTheDocument();
  expect(within(card).getByText("Fixed").nextSibling).toHaveTextContent("2");
  // Before and now, so the counts under it add up to it.
  expect(
    within(card).getAllByText("Failed page tests: 2 before, 5 now"),
  ).toHaveLength(2);
  // One failed test to fix first, with why it leads: the worst new one.
  expect(
    within(within(card).getByRole("list", { name: "Fix first" }))
      .getAllByRole("listitem")
      .map((item) => item.querySelector("p")?.textContent),
  ).toEqual(["Title of A"]);
  expect(
    within(card).getByText("The previous check found no issue with this rule."),
  ).toBeInTheDocument();
  // Beside the counts, and again in the full comparison in the fold.
  expect(
    within(card).getAllByText(
      "The tests changed between the two checks. 40 tests both checks ran are compared, 3 left out.",
    ),
  ).toHaveLength(2);
  expect(
    within(card).getAllByText(
      "1 open issue has no clear result in the earlier check. It does not count as new.",
    ),
  ).toHaveLength(2);
});

it("opens the card with the failed tests now when the earlier check counted no page issues", () => {
  const value = diff({
    notCheckedBefore: 1,
    numbers: { issues: { from: null, to: 1 }, moves: [], moveCount: 0 },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  const card = screen.getByTestId("seo-agent-run-diff-card");
  expect(within(card).getAllByText("Failed page tests now: 1")).toHaveLength(2);
  // New, fixed and still open are 0: this note beside them says where the open issue went.
  expect(
    within(card).getAllByText(
      "1 open issue has no clear result in the earlier check. It does not count as new.",
    ),
  ).toHaveLength(2);
});

it("keeps a comparison without issue totals in its fold on the Agent tab", () => {
  // Two ranking checks with no move: no issue total, so no three zeros.
  const value = diff({});
  show(value, <SeoRunDiffCard diff={value} />);
  expect(screen.queryByTestId("seo-agent-run-diff-card")).toBeNull();
  expect(
    screen.getByText("What changed since the check before"),
  ).toBeInTheDocument();
});

it("shows the link counts of the selected pages as both checks read them, once, and the worst still-open test to fix first", () => {
  const value = diff({
    new: [issue("C")],
    newCount: 1,
    stillOpen: [{ ...issue("A"), severity: "critical" }],
    stillOpenCount: 1,
    numbers: {
      issues: { from: 2, to: 3 },
      moves: [],
      moveCount: 0,
      pageLinks: [
        {
          pageUrl: "https://example.com/pricing",
          backlinks: { from: 120, to: 135 },
          referringDomains: { from: 12, to: 14 },
        },
        {
          pageUrl: "https://example.com/about",
          backlinks: { from: 40, to: 40 },
          referringDomains: null,
        },
      ],
    },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  const card = screen.getByTestId("seo-agent-run-diff-card");
  const links = within(card).getAllByRole("list", {
    name: "Backlinks and linking sites",
  });
  // The open card shows them: its fold leaves them out.
  expect(links).toHaveLength(1);
  expect(
    within(links[0]!)
      .getAllByRole("listitem")
      .map((node) => node.textContent),
  ).toEqual([
    "/pricingBacklinks: 120 → 135Linking sites: 12 → 14",
    // A count one read lacks is no zero.
    "/aboutBacklinks: 40 → 40Linking sites: not available",
  ]);
  // Severity leads over being new: a critical still failing comes before a new major one.
  expect(
    within(within(card).getByRole("list", { name: "Fix first" })).getByText(
      "Title of A",
    ),
  ).toBeInTheDocument();
  expect(
    within(card).getByText("This test failed in both checks."),
  ).toBeInTheDocument();
});

it("keeps a comparison of link counts without issue totals in its fold, and says no ranking moves only where nothing changed", () => {
  const value = diff({
    numbers: {
      issues: { from: null, to: null },
      moves: [],
      moveCount: 0,
      pageLinks: [
        {
          pageUrl: "https://example.com/pricing",
          backlinks: null,
          referringDomains: { from: 3, to: 5 },
        },
      ],
    },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  expect(screen.queryByTestId("seo-agent-run-diff-card")).toBeNull();
  expect(screen.getByText("Backlinks: not available")).toBeInTheDocument();
  expect(screen.getByText("Linking sites: 3 → 5")).toBeInTheDocument();
  expect(screen.queryByText("No ranking moves to show.")).toBeNull();
});

it("shows the link counts of a first read as the baseline, a missing count saying so", () => {
  show(
    diff({}),
    <SeoRunDiffBaseline
      links={[
        {
          pageUrl: "https://example.com/pricing",
          backlinks: 135,
          referringDomains: 14,
        },
        {
          pageUrl: "https://example.com/about",
          backlinks: null,
          referringDomains: null,
        },
      ]}
    />,
  );
  const block = screen.getByTestId("seo-agent-link-baseline");
  expect(
    within(block)
      .getAllByRole("listitem")
      .map((node) => node.textContent),
  ).toEqual([
    "/pricingBacklinks: 135Linking sites: 14",
    "/aboutBacklinks: not availableLinking sites: not available",
  ]);
  expect(
    within(block).getByText(
      "These counts are the baseline for the next comparison.",
    ),
  ).toBeInTheDocument();
});

it("identifies pages on different hosts when both have the same path", () => {
  const value = diff({});
  show(
    value,
    <SeoRunDiffBaseline
      links={[
        {
          pageUrl: "https://shop.example.com/pricing",
          backlinks: 12,
          referringDomains: 3,
        },
        {
          pageUrl: "https://docs.example.com/pricing",
          backlinks: 4,
          referringDomains: 1,
        },
      ]}
    />,
  );
  expect(screen.getByText("shop.example.com/pricing")).toBeInTheDocument();
  expect(screen.getByText("docs.example.com/pricing")).toBeInTheDocument();
});

const previousPlan = (
  status: NonNullable<ProjectSeoRunDiff["previousPlan"]>["status"],
) => ({
  action: "Add internal links from the homepage to /pricing.",
  nextCheck:
    "Repeat the page check for /pricing: the homepage should link to it.",
  status,
});
/** The outcome paragraph under the plan's action: what this check found, then the next action. */
const outcome = () =>
  screen.getByText("Last audit\u2019s priority").parentElement?.children[2]
    ?.textContent;

it("names the last audit's priority, what this check found on it and the next action, between the counts and the test to fix first", () => {
  const value = diff({
    new: [issue("A")],
    newCount: 1,
    numbers: { issues: { from: 2, to: 3 }, moves: [], moveCount: 0 },
    previousPlan: previousPlan("still_open"),
  });
  show(value, <SeoRunDiffCard diff={value} />);
  const card = screen.getByTestId("seo-agent-run-diff-card");
  const order = Array.from(card.querySelectorAll("p, h4")).map(
    (node) => node.textContent,
  );
  const move = order.indexOf(
    "Add internal links from the homepage to /pricing.",
  );
  expect(move).toBeGreaterThan(order.indexOf("New"));
  expect(move).toBeLessThan(order.indexOf("Fix first"));
  expect(outcome()).toBe(
    "The issue is still present. Check the published page before trying another fix.",
  );
  // The plan's own check belongs to a step nobody measured yet.
  expect(screen.queryByText(previousPlan("still_open").nextCheck)).toBeNull();
});

it("shows the last audit's priority open above the fold of a comparison without issue totals", () => {
  const value = diff({ previousPlan: previousPlan("ranks_stable") });
  show(value, <SeoRunDiffCard diff={value} />);
  expect(screen.queryByTestId("seo-agent-run-diff-card")).toBeNull();
  expect(outcome()).toBe(
    "Rankings held steady. Compare them again after the next check.",
  );
  expect(
    screen.getByText("What changed since the check before"),
  ).toBeInTheDocument();
  // Steady rankings were measured: they are not a step this check did not measure.
  expect(screen.queryByText("This check did not measure it.")).toBeNull();
});

it("shows the plan's own check for a step this check did not measure", () => {
  const value = diff({ previousPlan: previousPlan("unmeasured") });
  show(value, <SeoRunDiffCard diff={value} />);
  expect(outcome()).toBe("This check did not measure it.");
  expect(
    screen.getByText(previousPlan("unmeasured").nextCheck),
  ).toBeInTheDocument();
});

it.each([
  [
    "cleared",
    "The issue is gone from this check. Stop repeating this fix and move on.",
  ],
  [
    "partial",
    "Part of it is fixed, the rest is still present. Continue with the remaining fixes.",
  ],
  ["ranks_up", "Rankings moved up. Keep measuring before building on it."],
  ["ranks_down", "Rankings moved down. Review the approach."],
  [
    "ranks_mixed",
    "Rankings moved both ways. Look at the results per device and query.",
  ],
] as const)(
  "names the outcome and next action for a step that is %s",
  (status, sentence) => {
    const value = diff({ previousPlan: previousPlan(status) });
    show(value, <SeoRunDiffCard diff={value} />);
    expect(outcome()).toBe(sentence);
  },
);

it("shows no last audit's priority where the earlier check wrote no plan", () => {
  const value = diff({
    numbers: { issues: { from: 2, to: 3 }, moves: [], moveCount: 0 },
  });
  show(value, <SeoRunDiffCard diff={value} />);
  expect(screen.queryByText("Last audit\u2019s priority")).toBeNull();
});

it("leaves out the comparison fold when the runs are not comparable", () => {
  // The check line says why: the fold would hold that one sentence again.
  const notComp = diff({ comparable: false, reason: "market" });
  show(notComp, <SeoRunDiffCard diff={notComp} />);
  expect(screen.queryByTestId("seo-agent-run-diff")).toBeNull();
  expect(screen.queryByTestId("seo-agent-run-diff-card")).toBeNull();
});

it("keeps historical rechecks tied to their report and includes unverified actions in the total", () => {
  const run = {
    kind: "audit_full",
    observationId: "a",
    observedAt: new Date(),
    issues: 1,
    seconds: 10,
    recheck: {
      baselineId: "prior",
      baselineAt: new Date("2026-10-25T10:00:00Z"),
      actions: { passed: 2, partial: 1, stillOpen: 0, unverified: 4 },
      findings: { passed: 3, stillOpen: 1, unverified: 2 },
    },
  };
  const workspace = {
    runs: [run, { ...run, observationId: "b", recheck: undefined }],
  };
  show(
    diff({}),
    <>
      <SeoRecheck workspace={workspace} observationId="a" />
      <SeoRecheck workspace={workspace} observationId="b" />
    </>,
  );
  expect(
    screen.getAllByText(/Follow-up on the Oct 25, 2026 audit/),
  ).toHaveLength(1);
  expect(
    screen.getByText(/Previous actions .7.*4 unverified/),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Previous issues .6.*2 unverified/),
  ).toBeInTheDocument();
});
