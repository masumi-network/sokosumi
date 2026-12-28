import type { PublicSeoPayload } from "@/helpers/project-seo-report";

import {
  issueIdentity,
  SEO_ISSUE_SEVERITIES,
} from "./project-seo-check-identity";

type Check = PublicSeoPayload["checks"][number];

/** One stored audit the recheck reads. */
export interface RecheckAudit {
  id: string;
  observedAt: Date;
  payload: PublicSeoPayload;
}

export type RecheckOutcome = "closed" | "still_fired" | "not_compared";
export type RecheckStatus = "done" | "partial" | "open" | "not_compared";

/** One page rule an action names, and what the newer audit says about it. */
export interface RecheckPair {
  pageUrl: string;
  rowId: string;
  device: string | null;
  outcome: RecheckOutcome;
  baselineObservationId: string | null;
  baselineObservedAt: string | null;
  /** The audit whose row gave the outcome. */
  checkedObservationId: string | null;
  ruleKey: string | null;
  finalUrl: string | null;
}

export interface ActionRecheck {
  observationId: string;
  actionId: string;
  status: RecheckStatus;
  pairs: RecheckPair[];
}

/** The stored status of an action from an earlier recheck. */
export type PriorRecheck = Pick<ActionRecheck, "status" | "pairs">;

const pairKey = (pair: Pick<RecheckPair, "pageUrl" | "rowId" | "device">) =>
  JSON.stringify([pair.pageUrl, pair.rowId, pair.device]);

/** A pass or a fired row is a read of the rule; a blocked or not checked row is none. */
const isRead = (check: Check) =>
  check.result === "pass" || check.result === "fired";

/** A finding with no device must be checked on both desktop and mobile. */
export function findingDevices(finding: PublicSeoPayload["findings"][number]) {
  return finding.device ? [finding.device] : (["desktop", "mobile"] as const);
}

/** Contradictory evidence must not turn a pass into a verified fix by row order. */
export function checksByIssue(payload: PublicSeoPayload) {
  const checks = new Map<string, Check | undefined>();
  for (const check of payload.checks) {
    if (check.outsideSiteMarket) continue;
    const key = issueIdentity(payload, check);
    checks.set(key, checks.has(key) ? undefined : check);
  }
  for (const finding of payload.findings) {
    if (!SEO_ISSUE_SEVERITIES.has(finding.severity)) continue;
    for (const device of findingDevices(finding)) {
      const key = issueIdentity(payload, { ...finding, device });
      if (checks.get(key)?.result === "pass") checks.delete(key);
    }
  }
  return checks;
}

/** What an audit read of an issue: its result, and the rule that gave it. */
export interface IssueRead {
  result: Check["result"];
  ruleKey: string | null;
  rulebookVersion: PublicSeoPayload["rulebookVersion"];
}

const readOf = (payload: PublicSeoPayload, check: Check): IssueRead => ({
  result: check.result,
  ruleKey: check.ruleKey ?? null,
  rulebookVersion: payload.rulebookVersion,
});

/** A check's read, or none when the audit could not read the issue. */
const readIfAny = (payload: PublicSeoPayload, check: Check | undefined) =>
  check && isRead(check) ? readOf(payload, check) : undefined;

/** Two reads of one issue compare when the same rule gave both. A report from before rule keys: the same rulebook is the same rule. */
const sameRule = (a: IssueRead, b: IssueRead) =>
  a.ruleKey && b.ruleKey
    ? a.ruleKey === b.ruleKey
    : !a.ruleKey && !b.ruleKey && a.rulebookVersion === b.rulebookVersion;

/** The issues an audit read, each with what it read. */
export const readIssues = (payload: PublicSeoPayload) =>
  new Map(
    [...checksByIssue(payload)].flatMap(([key, check]) =>
      check && isRead(check) ? [[key, readOf(payload, check)] as const] : [],
    ),
  );

/** Each issue the audits read, with its reads in the audits' order. */
export function readsByIssue(payloads: Iterable<PublicSeoPayload>) {
  const reads = new Map<string, IssueRead[]>();
  for (const payload of payloads)
    for (const [issue, read] of readIssues(payload))
      reads.set(issue, [...(reads.get(issue) ?? []), read]);
  return reads;
}

/**
 * Newer audits' reads of an issue supersede a late audit's verdict on it when the newest read by the same rule
 * found another result, or when the late audit did not read it.
 */
export const contradicts = (
  newer: ReadonlyMap<string, readonly IssueRead[]>,
  issue: string,
  late: IssueRead | undefined,
) => {
  const reads = newer.get(issue);
  if (!reads?.length) return false;
  if (!late) return true;
  const read = reads.findLast((item) => sameRule(item, late));
  return !!read && read.result !== late.result;
};

export function recheckOutcome(
  baseline: { audit: RecheckAudit; check: Check },
  next: { audit: RecheckAudit; check: Check },
): RecheckOutcome {
  const before = baseline.check,
    after = next.check;
  // Only a rule a full audit read on the page alone, with the same rule and the same final address, can close an action.
  if (
    baseline.audit.payload.kind === "audit_full" &&
    next.audit.payload.kind === "audit_full" &&
    before.result === "fired" &&
    after.result === "pass" &&
    before.pageOnly &&
    after.pageOnly &&
    before.ruleKey &&
    before.ruleKey === after.ruleKey &&
    before.finalUrl &&
    before.finalUrl === after.finalUrl
  )
    return "closed";
  if (after.result !== "fired") return "not_compared";
  return sameRule(
    readOf(baseline.audit.payload, before),
    readOf(next.audit.payload, after),
  )
    ? "still_fired"
    : "not_compared";
}

function actionStatus(pairs: RecheckPair[]): RecheckStatus {
  const closed = pairs.filter((pair) => pair.outcome === "closed").length;
  if (closed && closed === pairs.length) return "done";
  if (closed) return "partial";
  return pairs.some((pair) => pair.outcome === "still_fired")
    ? "open"
    : "not_compared";
}

/**
 * What the newer audit `next` says about each action of the earlier audits. A pair's baseline is the newest audit
 * before `next`, from the action's own audit on, that read the rule (pass or fired). The issue identity binds the page,
 * rule, device and market, so a row of another country or language never pairs. `prior` gives an action's stored
 * status: a done action is left out, and a pair an earlier recheck closed stays closed until its rule fires again. A
 * pair whose issue `superseded` names, given what `next` read of it, keeps its stored outcome, as a newer audit read
 * that issue otherwise.
 */
export function recheckSeoAuditActions(
  next: RecheckAudit,
  earlier: RecheckAudit[],
  prior: (
    observationId: string,
    actionId: string,
  ) => PriorRecheck | undefined = () => undefined,
  superseded: (issue: string, read: IssueRead | undefined) => boolean = () =>
    false,
): ActionRecheck[] {
  const audits = earlier
    .filter((audit) => audit.observedAt < next.observedAt)
    .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
  const checks = new Map(
    audits.map((audit) => [audit, checksByIssue(audit.payload)]),
  );
  const nextChecks = checksByIssue(next.payload);
  return audits.flatMap((audit, index) => {
    const findings = new Map(
      audit.payload.findings.map((finding) => [finding.id, finding]),
    );
    // The audits from the action's own one up to `next`, newest first.
    const since = audits.slice(0, index + 1);
    return audit.payload.actions.flatMap((action) => {
      const stored = prior(audit.id, action.id);
      if (stored?.status === "done") return [];
      const storedPairs = new Map(
        (stored?.pairs ?? []).map((pair) => [pairKey(pair), pair]),
      );
      const pairs = new Map<string, RecheckPair>();
      const linked = action.findingIds.flatMap((id) => {
        const finding = findings.get(id);
        if (!finding) return [];
        if (finding.device) return [finding];
        const rows = findingDevices(finding).map((device) => ({
          ...finding,
          device,
        }));
        // A later failure on another device cannot fill a gap in the original evidence.
        return rows.every(
          (row) =>
            checks.get(audit)!.get(issueIdentity(audit.payload, row))
              ?.result === "fired",
        )
          ? rows
          : [finding];
      });
      for (const finding of linked) {
        const key = issueIdentity(audit.payload, finding);
        if (pairs.has(key)) continue;
        const pair: RecheckPair = {
          pageUrl: finding.pageUrl,
          rowId: finding.rowId,
          device: finding.device,
          outcome: "not_compared",
          baselineObservationId: null,
          baselineObservedAt: null,
          checkedObservationId: null,
          ruleKey: null,
          finalUrl: null,
        };
        pairs.set(key, pair);
        const baseline = since
          .map((item) => ({ audit: item, check: checks.get(item)!.get(key) }))
          .find(
            (item): item is { audit: RecheckAudit; check: Check } =>
              !!item.check && isRead(item.check),
          );
        const after = nextChecks.get(key);
        // A finding without a device names no one row. A newer read of the issue supersedes this report on it.
        if (
          !finding.device ||
          !baseline ||
          !after ||
          superseded(key, readIfAny(next.payload, after))
        )
          continue;
        pair.baselineObservationId = baseline.audit.id;
        pair.baselineObservedAt = baseline.audit.observedAt.toISOString();
        pair.ruleKey = after.ruleKey ?? baseline.check.ruleKey ?? null;
        pair.finalUrl = after.finalUrl ?? null;
        pair.checkedObservationId = next.id;
        pair.outcome = recheckOutcome(baseline, { audit: next, check: after });
      }
      const list = [...pairs].map(([issue, pair]) => {
        const before = storedPairs.get(pairKey(pair));
        if (
          before &&
          superseded(issue, readIfAny(next.payload, nextChecks.get(issue)))
        )
          return before;
        return before?.outcome === "closed" && pair.outcome !== "still_fired"
          ? before
          : pair;
      });
      return [
        {
          observationId: audit.id,
          actionId: action.id,
          status: actionStatus(list),
          pairs: list,
        },
      ];
    });
  });
}
