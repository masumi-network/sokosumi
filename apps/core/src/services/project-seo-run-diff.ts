import type { PublicSeoPayload } from "@/helpers/project-seo-report";
import { scopedAuditPlan } from "@/helpers/seo-audit-plan";
import {
  SEO_RUN_DIFF_ITEMS,
  type SeoRunDiff,
} from "@/schemas/project-seo-run-diff.schema";

import {
  issueIdentity,
  SEO_ISSUE_SEVERITIES,
} from "./project-seo-check-identity";
import {
  isSeoRankMove,
  seoRankMoves,
  seoRankNoiseBand,
  seoRunMismatch,
} from "./project-seo-monitor-change";
import { seoRunActionChange } from "./project-seo-run-action-diff";
import { normalizeSeoUrl } from "./project-seo-store";

/** One stored check of the selected pages with its parsed result. */
export interface SeoRunDiffSource {
  id: string;
  kind: string;
  observedAt: Date;
  pageIds: string[];
  payload: PublicSeoPayload;
}

/** What the workspace read adds to its own checks for the comparison. */
export interface SeoRunDiffInput {
  /** Checks older than a full evidence list: a check can compare with one of them, and they show nowhere else. */
  diffBaselines?: SeoRunDiffSource[];
}

type Issue = SeoRunDiff["new"][number];
export type Selected = (pageUrl: string) => boolean;

const SEVERITY_ORDER: Issue["severity"][] = ["critical", "major", "minor"];

/**
 * The issue a row belongs to: `issueIdentity` without the device. Finding ids change with every check, and
 * `seoIssueKey` holds the id of its check, so neither names an issue in two checks. The device is left out as the
 * issue count leaves it out: one rule that fails on mobile and on desktop is one issue on that page. An action names
 * the issues it fixes with it.
 */
export const issueKey = (
  payload: PublicSeoPayload,
  row: { pageUrl: string; rowId: string },
) => issueIdentity(payload, { ...row, device: null });

type Devices = Map<string, Set<string | null>>;
const addDevice = (devices: Devices, key: string, device: string | null) =>
  devices.set(key, (devices.get(key) ?? new Set()).add(device));

const stateCache = new WeakMap<
  Selected,
  WeakMap<PublicSeoPayload, ReturnType<typeof readIssueStates>>
>();
/** The states of one check, read once for each selection: a check is compared with its neighbour on both sides. */
export function issueStates(payload: PublicSeoPayload, selected: Selected) {
  const cache = stateCache.get(selected) ?? new WeakMap();
  stateCache.set(selected, cache);
  const states = cache.get(payload) ?? readIssueStates(payload, selected);
  cache.set(payload, states);
  return states;
}

function readIssueStates(payload: PublicSeoPayload, selected: Selected) {
  const open = new Map<string, Issue>();
  // Devices a rule failed on, read from findings too: a finding can come without its checklist row.
  const failed: Devices = new Map(),
    // Devices an issue finding names: the devices a page issue is open on.
    issued: Devices = new Map(),
    // Devices where the rule fired with a note only: the check read the rule, and the issue is no longer open.
    noted: Devices = new Map();
  // Notes per rule and device: each note accounts for one row that fired, not for every row there.
  const notes = new Map<string, number>();
  for (const finding of payload.findings) {
    if (!selected(finding.pageUrl)) continue;
    const key = issueKey(payload, finding);
    if (!SEO_ISSUE_SEVERITIES.has(finding.severity)) {
      // A note alone says the rule was read. Other kinds of finding say nothing about the issue.
      if (finding.severity === "note") {
        addDevice(noted, key, finding.device);
        const at = `${key}\n${finding.device}`;
        notes.set(at, (notes.get(at) ?? 0) + 1);
      }
      continue;
    }
    addDevice(failed, key, finding.device);
    addDevice(issued, key, finding.device);
    const severity = finding.severity as Issue["severity"];
    const known = open.get(key);
    open.set(
      key,
      known
        ? {
            ...known,
            device: known.device === finding.device ? known.device : null,
            severity:
              SEVERITY_ORDER.indexOf(severity) <
              SEVERITY_ORDER.indexOf(known.severity)
                ? severity
                : known.severity,
          }
        : {
            rowId: finding.rowId,
            title: finding.title,
            pageUrl: finding.pageUrl,
            device: finding.device,
            severity,
          },
    );
  }
  const passed: Devices = new Map(),
    // Devices a row fired on, also with a note: where a finding that names no device is open.
    fired: Devices = new Map();
  // Every row counts, also two rows of one rule on one device: one that fired still blocks a fix.
  for (const check of payload.checks) {
    if (check.result !== "pass" && check.result !== "fired") continue;
    if (!selected(check.pageUrl)) continue;
    const key = issueKey(payload, check);
    if (check.result === "pass") addDevice(passed, key, check.device);
    // A row that fired with a note of its own did not fail there. A row with no note left failed.
    if (check.result !== "fired") continue;
    addDevice(fired, key, check.device);
    const at = `${key}\n${check.device}`;
    const left = notes.get(at) ?? 0;
    if (left) notes.set(at, left - 1);
    else addDevice(failed, key, check.device);
  }
  // A rule that also fired on a device without a finding failed on more than the device its finding names.
  for (const [key, issue] of open)
    if ((failed.get(key)?.size ?? 0) > 1)
      open.set(key, { ...issue, device: null });
  return { open, passed, failed, fired, issued, noted };
}

const measuredRules = (payload: PublicSeoPayload) =>
  payload.checks.length > 0 || payload.findings.length > 0;

/** A rule on one page: a rule read on another page says nothing about this one. */
const ruleOnPage = (row: { pageUrl: string; rowId: string }) =>
  `${normalizeSeoUrl(row.pageUrl)}\n${row.rowId}`;

const testedCache = new WeakMap<
  Selected,
  WeakMap<PublicSeoPayload, Set<string>>
>();
/** The rules a check read, once for each selection: the pairing asks it for every earlier check. */
function testedRules(payload: PublicSeoPayload, selected: Selected) {
  const cache = testedCache.get(selected) ?? new WeakMap();
  testedCache.set(selected, cache);
  const rules = cache.get(payload) ?? readTestedRules(payload, selected);
  cache.set(payload, rules);
  return rules;
}

/** The rules a check read on the selected pages, each with its page: a row that passed or fired, or a finding. A blocked row read nothing. */
const readTestedRules = (payload: PublicSeoPayload, selected: Selected) =>
  new Set(
    [
      ...payload.checks.filter(
        (row) => row.result === "pass" || row.result === "fired",
      ),
      ...payload.findings,
    ]
      .filter((row) => selected(row.pageUrl))
      .map(ruleOnPage),
  );

/** The rules both checks read on the selected pages, and how many only one of them read. */
function sharedRules(
  before: PublicSeoPayload,
  after: PublicSeoPayload,
  selected: Selected,
) {
  const earlier = testedRules(before, selected),
    later = testedRules(after, selected);
  const ids = new Set([...later].filter((id) => earlier.has(id)));
  return {
    ids,
    compared: ids.size,
    other: earlier.size + later.size - 2 * ids.size,
  };
}

/** The check with the findings of these rules only: an issue comes from a finding, so the rows of other rules name none. */
const onlyRules = (
  payload: PublicSeoPayload,
  ids: ReadonlySet<string>,
): PublicSeoPayload => ({
  ...payload,
  findings: payload.findings.filter((row) => ids.has(ruleOnPage(row))),
});

const bySeverity = (a: Issue, b: Issue) =>
  SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);

type PreviousPlanStatus = NonNullable<SeoRunDiff["previousPlan"]>["status"];

/** Match the plan's named queries by page and device. Reused or ambiguous reads give no verdict. */
function planRankStatus(
  previous: PublicSeoPayload,
  latest: PublicSeoPayload,
  page: string,
  targets: string[],
): PreviousPlanStatus {
  const normalize = (term: string) =>
    term.normalize("NFKC").trim().toLowerCase();
  const queries = new Set(targets.map(normalize));
  type Reading = PublicSeoPayload["keywords"][number];
  function reads(report: PublicSeoPayload) {
    const rows = new Map<string, Reading | null>();
    for (const row of report.keywords) {
      const query = normalize(row.keyword);
      if (!queries.has(query) || normalizeSeoUrl(row.pageUrl) !== page)
        continue;
      const key = JSON.stringify([query, row.device]);
      rows.set(key, rows.has(key) ? null : row);
    }
    return rows;
  }
  const earlier = reads(previous),
    later = reads(latest);
  const measured = new Set<string>();
  let up = false,
    down = false;
  for (const [key, before] of earlier) {
    const after = later.get(key);
    if (
      !before ||
      !after ||
      before.positionStatus !== "ranked" ||
      after.positionStatus !== "ranked" ||
      before.position === null ||
      after.position === null ||
      after.position < 1 ||
      seoRankNoiseBand(before.position) === null ||
      !(Date.parse(after.observedAt) > Date.parse(before.observedAt))
    )
      return "unmeasured";
    measured.add(normalize(before.keyword));
    if (isSeoRankMove(before.position, after.position)) {
      if (after.position < before.position) up = true;
      else down = true;
    }
  }
  if (measured.size !== queries.size) return "unmeasured";
  if (up && down) return "ranks_mixed";
  if (up) return "ranks_up";
  if (down) return "ranks_down";
  return "ranks_stable";
}

/** Measure only the earlier lead and the evidence it names, while both full reports are visible. */
function previousPlanOutcome(
  previous: PublicSeoPayload,
  latest: PublicSeoPayload,
  selected: Selected,
  fixed: Issue[],
  stillOpen: Issue[],
): SeoRunDiff["previousPlan"] {
  if (
    !previous.plan ||
    previous.kind !== "audit_full" ||
    latest.kind !== "audit_full" ||
    !previous.pageUrls.length ||
    !previous.pageUrls.every(selected) ||
    !latest.pageUrls.length ||
    !latest.pageUrls.every(selected)
  )
    return;
  const step = scopedAuditPlan(previous.plan, selected, previous.pageUrls)
    ?.steps[0];
  if (!step) return;
  const outcome = (status: PreviousPlanStatus) => ({
    action: step.action,
    nextCheck: step.nextCheck,
    status,
  });
  if (!step.pageUrl) return outcome("unmeasured");
  const page = normalizeSeoUrl(step.pageUrl);
  const onPage = (row: { pageUrl: string }) =>
    normalizeSeoUrl(row.pageUrl) === page;
  if (step.kind === "fix" || step.kind === "access") {
    const resolved = new Set(fixed.map((row) => issueKey(previous, row)));
    const open = new Set(stillOpen.map((row) => issueKey(previous, row)));
    const findings = new Map(
      previous.findings.filter(onPage).map((row) => [row.id, row]),
    );
    const results = new Set<"cleared" | "still_open">();
    for (const id of step.actionIds) {
      const action = previous.actions.find(
        (row) => row.id === id && onPage(row),
      );
      if (!action?.findingIds.length) return outcome("unmeasured");
      for (const findingId of action.findingIds) {
        const finding = findings.get(findingId);
        if (!finding || !SEO_ISSUE_SEVERITIES.has(finding.severity))
          return outcome("unmeasured");
        const key = issueKey(previous, finding);
        if (resolved.has(key)) results.add("cleared");
        else if (open.has(key)) results.add("still_open");
        else return outcome("unmeasured");
      }
    }
    if (results.size === 2) return outcome("partial");
    return outcome(results.values().next().value ?? "unmeasured");
  }
  if (
    (step.kind === "content" || step.kind === "measure") &&
    step.queries?.length
  ) {
    return outcome(planRankStatus(previous, latest, page, step.queries));
  }
  return outcome("unmeasured");
}

/**
 * What the later check changed against the earlier one, per issue of the selected pages. An issue is new only where
 * the earlier check read its rule on a device that fails now and found no issue, and fixed only where the later check read it on every device it failed on and
 * found no issue: a pass, or a note alone.
 */
export function compareSeoRuns(
  previous: Pick<SeoRunDiffSource, "observedAt" | "payload">,
  latest: Pick<SeoRunDiffSource, "observedAt" | "payload">,
  selected: Selected,
): Omit<SeoRunDiff, "numbers"> & {
  issues: SeoRunDiff["numbers"]["issues"];
  moves: SeoRunDiff["numbers"]["moves"];
} {
  const mismatch = seoRunMismatch(previous.payload, latest.payload);
  // Across a rulebook change only the rules both checks tested are compared. Without such a rule nothing is.
  const shared =
    mismatch === "rulebook"
      ? sharedRules(previous.payload, latest.payload, selected)
      : null;
  const reason = shared?.compared ? null : mismatch;
  const earlier = shared
      ? onlyRules(previous.payload, shared.ids)
      : previous.payload,
    later = shared ? onlyRules(latest.payload, shared.ids) : latest.payload;
  const before = issueStates(earlier, selected),
    after = issueStates(later, selected);
  const added: Issue[] = [],
    fixed: Issue[] = [],
    stillOpen: Issue[] = [];
  let notCheckedAgain = 0,
    notCheckedBefore = 0;
  if (!reason) {
    for (const [key, issue] of after.open) {
      if (before.open.has(key)) stillOpen.push(issue);
      // New only where the earlier check read the rule on a device that fails now and found no issue there:
      // a pass beside a row that fired on the same device is no clear result.
      else {
        const clear = (device: string | null) =>
          !before.failed.get(key)?.has(device) &&
          (before.passed.get(key)?.has(device) ||
            before.noted.get(key)?.has(device));
        // A finding that names no device is new only where every device a row fired on, and every device another
        // finding names, was clear before, and never without a row that fired.
        const anyDevice = after.issued.get(key)?.has(null);
        const firedOn = [...(after.fired.get(key) ?? [])].filter(
          (device) => device,
        );
        const devices = anyDevice
          ? [
              ...new Set([
                ...firedOn,
                ...[...(after.issued.get(key) ?? [])].filter(
                  (device) => device,
                ),
              ]),
            ]
          : [...(after.issued.get(key) ?? [])];
        if (
          anyDevice
            ? firedOn.length > 0 && devices.every(clear)
            : devices.some(clear)
        )
          added.push(issue);
        else notCheckedBefore += 1;
      }
    }
    for (const [key, issue] of before.open) {
      if (after.open.has(key)) continue;
      const read = new Set([
        ...(after.passed.get(key) ?? []),
        ...(after.noted.get(key) ?? []),
      ]);
      // A finding that names no device is open on every device a row fired on, also one a note answered, as the
      // new issues read it, and is fixed only where such a row exists. Every row that fired now has a note of its
      // own, so no device failed.
      const failedBefore = [...(before.failed.get(key) ?? [])];
      const firedOn = [...(before.fired.get(key) ?? [])].filter(
        (device) => device,
      );
      const failedOn = !before.issued.get(key)?.has(null)
        ? failedBefore
        : firedOn.length
          ? [
              ...new Set([
                ...firedOn,
                ...failedBefore.filter((device) => device),
              ]),
            ]
          : [];
      if (
        failedOn.length > 0 &&
        failedOn.every((device) => read.has(device)) &&
        !after.failed.has(key)
      )
        fixed.push(issue);
      else notCheckedAgain += 1;
    }
  }
  const moves = reason
    ? []
    : seoRankMoves(earlier, later).filter((move) => selected(move.pageUrl));
  const previousPlan =
    !reason &&
    previousPlanOutcome(
      previous.payload,
      latest.payload,
      selected,
      fixed,
      stillOpen,
    );
  const list = (issues: Issue[]) =>
    issues.sort(bySeverity).slice(0, SEO_RUN_DIFF_ITEMS);
  return {
    from: previous.observedAt.toISOString(),
    to: latest.observedAt.toISOString(),
    comparable: !reason,
    ...(previousPlan && { previousPlan }),
    ...(reason && { reason }),
    ...(!reason &&
      shared && {
        rulebookChange: { compared: shared.compared, other: shared.other },
      }),
    new: list(added),
    newCount: added.length,
    fixed: list(fixed),
    fixedCount: fixed.length,
    ...(!reason && {
      actions: seoRunActionChange(earlier, later, selected, { added, fixed }),
    }),
    stillOpen: list(stillOpen),
    stillOpenCount: stillOpen.length,
    notCheckedAgain,
    notCheckedBefore,
    // The issues this comparison reads, so the two totals always add up to its lists.
    // A check that stored no rule row and no finding measured no page rule: it has no issue count.
    issues: reason
      ? { from: null, to: null }
      : {
          from: measuredRules(earlier) ? before.open.size : null,
          to: measuredRules(later) ? after.open.size : null,
        },
    moves,
  };
}

/** The checks that test the rules of a page. */
const PAGE_RULE_KINDS = new Set(["page_check", "audit_lite", "audit_full"]);

/**
 * A check of page rules read a page where one of its rules passed, fired or left a finding there. A page it names but
 * only blocked was not read, nor a page of a check that stored no checklist rows: a note alone is no read. Such a
 * check that read rankings, or a check of another kind, such as a ranking check, is read by the pages it names.
 */
function readsEveryUrl(
  payload: PublicSeoPayload,
  selectedUrls: ReadonlySet<string>,
) {
  // A check of another kind is read by its page ids, which the caller tests.
  return (
    !PAGE_RULE_KINDS.has(payload.kind) ||
    readUrls(payload, selectedUrls).size === selectedUrls.size
  );
}

/** The selected pages a check read, by the rule of `readsEveryUrl`. A check of another kind read the pages it names. */
function readUrls(
  payload: PublicSeoPayload,
  selectedUrls: ReadonlySet<string>,
): Set<string> {
  const urls = [...selectedUrls].map(normalizeSeoUrl);
  // A crawl continuation read no rule, rank or link of a page: it shares no page to compare.
  if (payload.kind === "crawl_next") return new Set();
  if (!PAGE_RULE_KINDS.has(payload.kind)) {
    const named = new Set(payload.pageUrls.map(normalizeSeoUrl));
    return new Set(urls.filter((url) => named.has(url)));
  }
  if (!payload.checks.length) {
    // Such a check read a page only where it holds a usable rank or an issue finding for that page.
    const ranked = new Set(
      [
        ...payload.keywords.filter(
          (row) => row.positionStatus !== "unavailable",
        ),
        ...payload.findings.filter((row) =>
          SEO_ISSUE_SEVERITIES.has(row.severity),
        ),
      ].map((row) => normalizeSeoUrl(row.pageUrl)),
    );
    return new Set(urls.filter((url) => ranked.has(url)));
  }
  const read = new Set(
    [
      ...payload.checks.filter(
        (check) => check.result === "pass" || check.result === "fired",
      ),
      ...payload.findings,
    ].map((row) => normalizeSeoUrl(row.pageUrl)),
  );
  return new Set(urls.filter((url) => read.has(url)));
}

/** Two checks compared on the selected pages both read. */
function seoRunDiffPair(
  previous: SeoRunDiffSource,
  run: SeoRunDiffSource,
  both: ReadonlySet<string>,
  selectedCount: number,
) {
  const diff = compareSeoRuns(previous, run, (url) =>
    both.has(normalizeSeoUrl(url)),
  );
  return {
    previous,
    diff:
      diff.comparable && both.size < selectedCount
        ? { ...diff, pages: { compared: both.size, selected: selectedCount } }
        : diff,
  };
}

/**
 * The check to compare with: the latest earlier check of the same kind that read every selected page, with the same
 * Market and rulebook where one exists. Checks of two Markets that take turns each keep their own line.
 */
function seoRunDiffOf(
  run: SeoRunDiffSource,
  sources: SeoRunDiffSource[],
  readsAll: (source: SeoRunDiffSource) => boolean,
  selected: Selected,
  selectedUrls: ReadonlySet<string>,
) {
  const earlier = sources
    .filter(
      (source) =>
        source.kind === run.kind &&
        source.payload.lightAudit === run.payload.lightAudit &&
        source.observedAt < run.observedAt,
    )
    .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
  if (!earlier.length) return null;
  const full = earlier.filter(readsAll);
  if (!readsAll(run) || !full.length) {
    // Not every selected page was read by both checks: compare the pages both read, with the latest earlier check
    // that shares one. The diff says how many pages it covers, so no page reads as fixed for being left out.
    const read = readUrls(run.payload, selectedUrls);
    const sharing = earlier.flatMap((previous) => {
      const theirs = readUrls(previous.payload, selectedUrls);
      const both = new Set([...read].filter((url) => theirs.has(url)));
      return both.size ? [{ previous, both }] : [];
    });
    // The same Market and rulebook first, as for a check of every page.
    const ordered = [
      ...sharing.filter(
        ({ previous }) => !seoRunMismatch(previous.payload, run.payload),
      ),
      ...sharing.filter(({ previous }) =>
        seoRunMismatch(previous.payload, run.payload),
      ),
    ];
    let refused: ReturnType<typeof seoRunDiffPair> | undefined;
    for (const { previous, both } of ordered) {
      const pair = seoRunDiffPair(previous, run, both, selectedUrls.size);
      if (pair.diff.comparable) return pair;
      refused ??= pair;
    }
    // The checks share a page and still do not compare: say why, not that they share no page.
    if (refused) return refused;
    return {
      previous: earlier[0],
      diff: {
        ...compareSeoRuns(earlier[0], run, () => false),
        comparable: false,
        reason: "pages" as const,
        issues: { from: null, to: null },
        moves: [],
        rulebookChange: undefined,
        actions: undefined,
      },
    };
  }
  const mismatch = (source: SeoRunDiffSource) =>
    seoRunMismatch(source.payload, run.payload);
  const previous =
    full.find((source) => !mismatch(source)) ??
    // Then the same Market with another rulebook, where the two checks share a rule to compare.
    full.find(
      (source) =>
        mismatch(source) === "rulebook" &&
        sharedRules(source.payload, run.payload, selected).compared > 0,
    ) ??
    full.find((source) => mismatch(source) !== "market") ??
    full[0];
  return { previous, diff: compareSeoRuns(previous, run, selected) };
}

/** Compare distinct backlink reads for the same URL. Duplicate source rows have no unique measurement. */
function pageLinkChanges(
  before: PublicSeoPayload,
  after: PublicSeoPayload,
  selected: Selected,
) {
  type Read = PublicSeoPayload["competitors"][number];
  function ownReads(report: PublicSeoPayload) {
    const reads = new Map<string, Read | null>();
    for (const row of report.competitors) {
      if (row.role !== "page" || !selected(row.pageUrl)) continue;
      const url = normalizeSeoUrl(row.pageUrl);
      reads.set(url, reads.has(url) ? null : row);
    }
    return reads;
  }
  function counts(from: number | null, to: number | null) {
    return from !== null &&
      to !== null &&
      Number.isSafeInteger(from) &&
      from >= 0 &&
      Number.isSafeInteger(to) &&
      to >= 0
      ? { from, to }
      : null;
  }
  const previous = ownReads(before);
  const changes: NonNullable<SeoRunDiff["numbers"]["pageLinks"]> = [];
  for (const [pageUrl, latest] of ownReads(after)) {
    const earlier = previous.get(pageUrl);
    if (
      !earlier ||
      !latest ||
      Date.parse(latest.observedAt) <= Date.parse(earlier.observedAt)
    )
      continue;
    const backlinks = counts(earlier.backlinks, latest.backlinks);
    const referringDomains = counts(
      earlier.referringDomains,
      latest.referringDomains,
    );
    if (backlinks || referringDomains)
      changes.push({ pageUrl, backlinks, referringDomains });
  }
  return changes;
}

/** Each check with what it changed against the earlier comparable check. The first check of a kind has none. */
export function withSeoRunDiffs<T extends { observationId: string }>(
  runs: T[],
  {
    sources: shown,
    diffBaselines = [],
    selectedIds,
    selectedUrls,
  }: SeoRunDiffInput & {
    sources: SeoRunDiffSource[];
    selectedIds: ReadonlySet<string>;
    selectedUrls: ReadonlySet<string>;
  },
): Array<T & { runDiff?: SeoRunDiff }> {
  const selected: Selected = (url) => selectedUrls.has(normalizeSeoUrl(url));
  // Behind the checks the read shows, which come newest first: the stable sort pairs a check of the same time with a shown check first.
  const sources = [...shown, ...diffBaselines];
  // Read once per check: every later check asks it again.
  const reads = new Map(
    sources.map((source) => [
      source.id,
      [...selectedIds].every((id) => source.pageIds.includes(id)) &&
        readsEveryUrl(source.payload, selectedUrls),
    ]),
  );
  const readsAll = (source: SeoRunDiffSource) => reads.get(source.id) ?? false;
  return runs.map((run) => {
    const source = sources.find((item) => item.id === run.observationId);
    const pair =
      source && seoRunDiffOf(source, sources, readsAll, selected, selectedUrls);
    if (!source || !pair) return run;
    const links =
      pair.diff.comparable &&
      (source.kind === "audit_lite" || source.kind === "links")
        ? pageLinkChanges(pair.previous.payload, source.payload, selected)
        : [];
    const { moves, issues, ...lists } = pair.diff;
    return {
      ...run,
      runDiff: {
        ...lists,
        numbers: {
          issues,
          moves: moves.slice(0, SEO_RUN_DIFF_ITEMS),
          moveCount: moves.length,
          ...(links.length ? { pageLinks: links } : {}),
        },
      },
    };
  });
}
