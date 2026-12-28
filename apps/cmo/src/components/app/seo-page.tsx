"use client";

import type {
  CmoAuditAccess,
  CmoKeywordSearch,
  CmoMeasurement,
  CmoSeo,
  CmoSeoSuggestion,
} from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useCallback, useContext, useRef, useState } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { useInterval } from "../../hooks/effects/use-interval";
import { AGENT_NAME } from "../../lib/agent";
import { seoLead } from "../../lib/page-lead";
import {
  approvedChanges,
  liveChanges,
  measuring,
  needsOk,
  openIdeas,
} from "../../lib/seo-briefing";
import { plainIssueDetail, withoutAuditIds } from "../../lib/seo-copy";
import {
  changeText,
  positionChangeText,
  type SeoStep,
  siteFixes,
} from "../../lib/seo-next";
import { GoogleConnections } from "../google-connections";
import { LocalDay } from "../local-day";
import { SubmitButton } from "../submit-button";
import { PageLead } from "./page-lead";
import { SearchBrief, SearchOutcomes } from "./seo-brief";
import { Ideas, OnIt, SiteBuilderHandoff } from "./seo-briefing";
import { Article, LandingPage, PageChange, type SeoStatus } from "./seo-items";
import { KeywordSearch, SearchConsoleCard } from "./seo-research";
import { count, day, NOT_KNOWN, pagePath } from "./seo-research-format";
import { type CheckEvidence, SpotCheck } from "./spot-check";
import { CmoProjectIdContext } from "./view-link";

export interface SeoActions {
  checkEvidence?: CheckEvidence;
  loadSeo: () => Promise<CmoSeo | null>;
  setAuditAccess?: (access: CmoAuditAccess) => Promise<string | null>;
  searchKeywords: (
    topic: string,
  ) => Promise<{ search: CmoKeywordSearch | null; error: string | null }>;
  setSeoSuggestionStatus: (
    id: string,
    status: SeoStatus,
    /** With approved: the new text the owner read. */
    newText?: string | null,
  ) => Promise<string | null>;
  /** The owner's own wording for a change that waits on their OK. Absent against a Core that cannot take it. */
  setSeoSuggestionText?: (
    id: string,
    newText: string,
    seenNewText: string,
  ) => Promise<string | null>;
  /** Who puts the approved changes on the site; a null email removes them. With newLink the link sent before stops opening. */
  setSiteBuilder: (
    name: string | null,
    email: string | null,
    newLink?: boolean,
  ) => Promise<string | null>;
  /** One short email to the site builder, with a link to the approved changes. */
  sendSeoChangesToBuilder: () => Promise<string | null>;
  /** The owner published a landing page at this address on their site. */
  markLandingPageLive: (
    id: string,
    url: string,
  ) => Promise<{ note: string | null; error: string | null }>;
  /** No id: more article ideas, or with write one new article in full; an id: that article in full. */
  askCusoForArticles: (
    articleId?: string,
    write?: boolean,
  ) => Promise<string | null>;
  connectMeasurement: (
    provider: CmoMeasurement["provider"],
    from: "seo",
    alsoSearchConsole?: boolean,
    audit?: "both" | "search_console",
  ) => Promise<{
    url: string | null;
    error: string | null;
  }>;
}

/** What writing one article costs: about $0.015 of model time in the cmo-v12 eval run (1,085 words), at 100 credits a dollar. */
const ARTICLE_COST = "Each article uses about 2 credits of your plan.";

/** When the weekly audit runs next; null while it does not run at all. */
function auditSchedule(audit: CmoSeo["audit"], timeZone: string) {
  if (audit.status !== "active") return null;
  return audit.running ? (
    "Running now. Results show here in a few minutes."
  ) : audit.nextRunAt ? (
    <>
      Next audit: <LocalDay at={audit.nextRunAt} serverZone={timeZone} time />.
    </>
  ) : (
    "Runs once a week."
  );
}

function AuditCard({ seo, timeZone }: { seo: CmoSeo; timeZone: string }) {
  const { audit } = seo;
  const latest = audit.latest;
  const schedule =
    auditSchedule(audit, timeZone) ??
    (audit.status === "paused"
      ? "Paused until your CMO plan is paid."
      : audit.status === "not_started"
        ? `Starts once your plan is active and its credits cover ${audit.creditsPerAudit}.`
        : "The weekly audit is not available here yet.");
  return (
    <section className="card">
      <h3>Weekly site audit</h3>
      <p className="muted">
        Once a week {AGENT_NAME}'s SEO specialist checks{" "}
        {pagePath(seo.websiteUrl)} on mobile and desktop. Each audit costs{" "}
        {audit.creditsPerAudit} credits from your plan. {schedule}
      </p>
      {audit.skipped[0] ? (
        <p className="alert" role="status">
          Skipped on {day(audit.skipped[0])}: your credits could not cover the{" "}
          {audit.creditsPerAudit} an audit costs. Top up and the next one runs.
        </p>
      ) : null}
      {audit.lastFailedAt ? (
        <p className="alert" role="status">
          The audit on {day(audit.lastFailedAt)} did not finish, so nothing was
          charged.{" "}
          {audit.retryAt ? (
            <>
              It runs again on{" "}
              <LocalDay at={audit.retryAt} serverZone={timeZone} time />.
            </>
          ) : audit.failedTries > 1 ? (
            `It failed ${audit.failedTries} times in a row, so the next try is the weekly audit.`
          ) : (
            "The next one runs on schedule."
          )}
        </p>
      ) : null}
      {latest ? (
        <>
          <div className="grid4">
            <div className="kpi">
              <span className="label">Checked</span>
              <span className="v num">{day(latest.observedAt)}</span>
            </div>
            <div className="kpi">
              <span className="label">Checks passed</span>
              <span className="v num">
                {latest.passed} of {latest.checked}
              </span>
            </div>
            <div className="kpi">
              <span className="label">To fix</span>
              <span className="v num">{latest.issues.length}</span>
            </div>
          </div>
          <AuditReadings latest={latest} />
          {latest.issues.length > 0 ? (
            <div className="stack-sm">
              <span className="label">Checks that did not pass</span>
              <ul className="list">
                {latest.issues.map((issue) => (
                  <li key={`${issue.title}-${issue.pageUrl}`} className="li">
                    <span className="tag">{issue.severity}</span>
                    <span className="grow">
                      <b>{withoutAuditIds(issue.title)}</b>
                      <br />
                      <span className="note">
                        {pagePath(issue.pageUrl)}
                        {issue.detail
                          ? ` · ${plainIssueDetail(issue.detail)}`
                          : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p>Nothing to fix.</p>
          )}
        </>
      ) : (
        <p className="note">
          No audit yet. The first one lands here after it runs.
        </p>
      )}
    </section>
  );
}

/**
 * Why "passed" is not every check: some found something to fix, and the rest
 * only record a value (a title's length, a position). Those are listed, so
 * the numbers never contradict each other.
 */
function AuditReadings({
  latest,
}: {
  latest: NonNullable<CmoSeo["audit"]["latest"]>;
}) {
  // Core and CMO deploy apart: an older Core sends none of the three.
  const { failedChecks = 0, readingChecks = 0, readings = [] } = latest;
  if (failedChecks + readingChecks === 0) return null;
  const checks = (n: number) => `${n} ${n === 1 ? "check" : "checks"}`;
  return (
    <div className="stack-sm">
      <p className="note">
        {failedChecks > 0
          ? `${checks(failedChecks)} found what is listed to fix (one thing can show on your phone and desktop page). `
          : null}
        {readingChecks > 0
          ? `${checks(readingChecks)} only took a reading, such as how long your title is. A reading is not a problem.`
          : null}
      </p>
      {readings.length > 0 ? (
        <details>
          <summary>See the readings</summary>
          <ul className="list">
            {readings.map((reading) => (
              <li key={`${reading.title}-${reading.pageUrl}`} className="li">
                <span className="grow">
                  <b>{withoutAuditIds(reading.title)}</b>
                  <br />
                  <span className="note">
                    {pagePath(reading.pageUrl)}
                    {reading.detail
                      ? ` · ${plainIssueDetail(reading.detail)}`
                      : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** The four numbers that say how the site does on Google, with their trend. */
function GoogleNumbers({ seo }: { seo: CmoSeo }) {
  const { totals, previousTotals: before } = seo.searchConsole;
  const latest = seo.audit.latest;
  if (!totals && !latest) return null;
  const kpi = (label: string, value: string, change: string | null) => (
    <div className="kpi" key={label}>
      <span className="label">{label}</span>
      <span className="v num">{value}</span>
      {change ? <span className="note">{change}</span> : null}
    </div>
  );
  return (
    <section className="card">
      <h3>{totals ? "Google, last 28 days" : "Your site"}</h3>
      <div className="grid4">
        {totals
          ? [
              kpi(
                "Clicks",
                count(totals.clicks),
                changeText(totals.clicks, before?.clicks),
              ),
              kpi(
                "Seen in search",
                count(totals.impressions),
                changeText(totals.impressions, before?.impressions),
              ),
              kpi(
                "Average place on Google",
                totals.position?.toFixed(1) ?? NOT_KNOWN,
                positionChangeText(totals.position, before?.position),
              ),
            ]
          : null}
        {latest
          ? kpi(
              "Site checks",
              `${latest.passed} of ${latest.checked}`,
              `passed on ${day(latest.observedAt)}`,
            )
          : null}
      </div>
    </section>
  );
}

/** While the tab is open it reads again this often, so Cuso's new ideas show up. */
const REFRESH_MS = 20_000;

export function SeoPage({
  compose,
  reviewId,
  onReviewed,
  actions,
  measurement,
  measureError,
  timeZone,
}: {
  actions: SeoActions;
  /** Opens the chat with this text in the box. */
  compose?: (text: string) => void;
  reviewId?: string;
  onReviewed?: (id: string) => void;
  measurement: CmoMeasurement[];
  measureError?: string | null;
  /** The clock Cuso works on, for when the next audit runs. */
  timeZone: string;
}) {
  const projectId = useContext(CmoProjectIdContext);
  const [seo, setSeo] = useState<CmoSeo | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    const next = await actions.loadSeo().catch(() => null);
    if (id !== request.current) return;
    if (next) setSeo(next);
    setFailed(!next);
  }, [actions]);
  const warning = failed ? (
    <div role="alert" className="alert">
      {seo
        ? "Couldn’t refresh SEO. Showing the last audit."
        : "The SEO tab could not load. It tries again in a moment."}{" "}
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={refresh}
      >
        Try again
      </button>
    </div>
  ) : null;
  /**
   * Reads again only while the browser tab shows, and catches up when it
   * returns: each read renews the session, and a tab left in the background
   * must not count as opening CMO (docs/features/cmo-recovery-emails.md, F).
   */
  function poll() {
    if (document.visibilityState === "visible") void refresh();
  }
  useInterval(poll, REFRESH_MS, { onStart: refresh, resetKey: refresh });
  useEventListener("document", "visibilitychange", poll);

  if (!seo)
    return (
      <>
        <PageLead kicker="SEO" title="Reading your audit." />
        <div className="page-body">
          {warning ?? (
            <div className="empty">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <span>Loading</span>
            </div>
          )}
        </div>
      </>
    );

  const setStatus =
    (id: string, newText?: string | null) => async (status: SeoStatus) => {
      const error =
        status === "approved"
          ? await actions.setSeoSuggestionStatus(id, status, newText ?? null)
          : await actions.setSeoSuggestionStatus(id, status);
      setNote(error);
      if (!error && status !== "open") onReviewed?.(id);
      await refresh();
    };
  const ask = async (articleId?: string, write = false) => {
    const error = await actions.askCusoForArticles(articleId, write);
    setNote(
      error ??
        (articleId || write
          ? `${AGENT_NAME} is writing it. It shows here when it is done, and he tells you in the chat.`
          : `${AGENT_NAME} is looking for new ideas. They show here in a few minutes, and he tells you in the chat.`),
    );
  };
  const markLive = (id: string) => async (url: string) => {
    const result = await actions.markLandingPageLive(id, url);
    setNote(result.error ?? result.note);
    if (!result.error) onReviewed?.(id);
    await refresh();
  };
  const landingPages = seo.landingPages.filter((p) => p.status !== "dismissed");
  const fixes = siteFixes(seo);
  const { first: next, later } = needsOk(seo, reviewId);
  const waiting = next.length + later.length;
  const approved = approvedChanges(seo);
  // Core lists the oldest 100; the count is of all of them.
  const approvedCount = Math.max(seo.approvedCount ?? 0, approved.length);
  const closed = liveChanges(seo);
  const builder = seo.siteBuilder;
  const sendToBuilder = async () => {
    const error = await actions.sendSeoChangesToBuilder();
    setNote(error ?? `Sent to ${builder?.name ?? builder?.email ?? "them"}.`);
    await refresh();
  };
  // An older Core knows no approval: there a change goes straight to done.
  const canApprove = seo.siteBuilder !== undefined;
  const shown = new Set([...next, ...later].map((step) => step.item.id));
  const articles = seo.articles.filter(
    (a) => a.status !== "dismissed" && !shown.has(a.id),
  );
  const latest = seo.audit.latest;
  const { setSeoSuggestionText } = actions;
  const saveText =
    setSeoSuggestionText && canApprove
      ? (change: CmoSeoSuggestion) => async (text: string) => {
          const error = await setSeoSuggestionText(
            change.id,
            text,
            change.newText ?? "",
          );
          if (!error) await refresh();
          return error;
        }
      : null;
  const step = (item: SeoStep) =>
    item.kind === "change" ? (
      <PageChange
        key={item.item.id}
        change={item.item}
        setStatus={setStatus(item.item.id, item.item.newText)}
        approval={canApprove}
        {...(saveText && { saveText: saveText(item.item) })}
      />
    ) : (
      <Article
        key={item.item.id}
        article={item.item}
        markLive={markLive(item.item.id)}
        write={() => ask(item.item.id)}
        writeLabel="Approve and write"
        setStatus={setStatus(item.item.id)}
      />
    );

  return (
    <>
      <PageLead {...seoLead(seo, timeZone)} />
      <div className="page-body">
        {warning}
        {note ? (
          <p className="alert" role="status">
            {note}
          </p>
        ) : null}
        {seo.brief && (
          <SearchBrief
            seo={seo}
            brief={seo.brief}
            compose={compose}
            dismiss={(id) => setStatus(id)("dismissed")}
          />
        )}
        <section className="card" aria-label="Google connections">
          <GoogleConnections
            seo={seo}
            sources={measurement}
            onConnect={(provider, alsoSearchConsole, audit) =>
              actions.connectMeasurement(
                provider,
                "seo",
                alsoSearchConsole,
                ...(audit ? ([audit] as const) : []),
              )
            }
            {...(actions.setAuditAccess && {
              onAuditAccess: async (access: CmoAuditAccess) => {
                const error = await actions.setAuditAccess!(access);
                await refresh();
                return error;
              },
            })}
            measureError={measureError}
          />
        </section>
        <section className={next.length > 0 ? "card card-focus" : "card"}>
          <h3>
            {waiting === 0
              ? "Nothing needs your OK"
              : waiting === 1
                ? "1 thing needs your OK"
                : `${waiting} things need your OK`}
          </h3>
          {next.length === 0 ? (
            <p className="note">
              {fixes.length > 0
                ? "Nothing for you to decide right now. Send the fixes below on."
                : `The weekly audit and ${AGENT_NAME} add the next change here.`}
            </p>
          ) : (
            <>
              <p className="muted">
                Say yes to a change and it waits for your site. {AGENT_NAME}{" "}
                checks every week that it is live, then measures what it did.
              </p>
              <ol className="list">{next.map(step)}</ol>
            </>
          )}
          {later.length > 0 ? (
            <details>
              <summary className="note">{later.length} more</summary>
              <ul className="list">{later.map(step)}</ul>
            </details>
          ) : null}
        </section>
        {approved.length > 0 || builder?.email ? (
          <section className="card">
            <h3>Approved, not on your site yet</h3>
            {approved.length > 0 ? (
              <ul className="list">
                {approved.map((change) => (
                  <PageChange
                    key={change.id}
                    change={change}
                    setStatus={setStatus(change.id, change.newText)}
                    approval={canApprove}
                  />
                ))}
              </ul>
            ) : (
              <p className="note">Nothing is waiting to go on your site.</p>
            )}
            {approvedCount > approved.length ? (
              <p className="note">
                {approvedCount} are approved. This list shows the oldest{" "}
                {approved.length}; the rest follow as these go live.
              </p>
            ) : null}
            {builder ? (
              <SiteBuilderHandoff
                builder={builder}
                count={approvedCount}
                save={async (name, email, newLink) => {
                  const error = await actions.setSiteBuilder(
                    name,
                    email,
                    newLink,
                  );
                  if (!error) {
                    if (newLink)
                      setNote("New link made. The old one no longer opens.");
                    await refresh();
                  }
                  return error;
                }}
                send={sendToBuilder}
              />
            ) : null}
          </section>
        ) : null}
        <Ideas
          ideas={openIdeas(seo)}
          dismiss={(id) => setStatus(id)("dismissed")}
          {...(compose && { talk: compose })}
        />
        {closed.length > 0 ? (
          <section className="card">
            <h3>What it did for you</h3>
            <p className="muted">
              Each change is measured against the 28 days before it.
            </p>
            <ul className="list">
              {closed.map((change) => (
                <PageChange
                  key={change.id}
                  change={change}
                  setStatus={setStatus(change.id, change.newText)}
                  approval={canApprove}
                />
              ))}
            </ul>
          </section>
        ) : null}
        <SearchOutcomes
          outcomes={seo.outcomes?.filter(
            (item) =>
              item.article || !closed.some((c) => c.id === item.suggestionId),
          )}
        />
        <OnIt
          seo={seo}
          approved={approvedCount}
          measuring={measuring(seo)}
          schedule={auditSchedule(seo.audit, timeZone)}
        />
        <GoogleNumbers seo={seo} />
        {fixes.length > 0 ? (
          <section className="card">
            <h3>For whoever builds your site</h3>
            <p className="muted">
              The audit found{" "}
              {fixes.length === 1
                ? "1 technical fix"
                : `${fixes.length} technical fixes`}
              . You don't need to follow {fixes.length === 1 ? "it" : "them"}.
              {canApprove
                ? " Approve one and it joins the list your site builder opens. Or copy it, send it yourself and mark it Done."
                : ` Copy ${fixes.length === 1 ? "it" : "each one"} and send it to whoever builds your site, then mark it Done.`}
            </p>
            <ul className="list">
              {fixes.map((change) => (
                <PageChange
                  key={change.id}
                  change={change}
                  setStatus={setStatus(change.id, change.newText)}
                  approval={canApprove}
                />
              ))}
            </ul>
          </section>
        ) : null}
        <section className="card">
          <div className="seo-head">
            <h3>Articles</h3>
            <div className="seo-actions">
              <form action={() => ask()}>
                <SubmitButton className="button button-ghost button-small">
                  More ideas
                </SubmitButton>
              </form>
              <form action={() => ask(undefined, true)}>
                <SubmitButton className="button button-secondary button-small">
                  Write an article
                </SubmitButton>
              </form>
            </div>
          </div>
          <p className="muted">
            {AGENT_NAME} picks a search your buyers make and writes the whole
            article, ready to copy into your site. {ARTICLE_COST}
          </p>
          {articles.length === 0 &&
          !seo.articles.some((a) => shown.has(a.id)) ? (
            <p className="note">
              No article ideas yet. Ask for some and {AGENT_NAME} looks at what
              your buyers search for.
            </p>
          ) : null}
          {articles.length > 0 ? (
            <ul className="list">
              {articles.map((article) => (
                <Article
                  key={article.id}
                  article={article}
                  markLive={markLive(article.id)}
                  write={() => ask(article.id)}
                  setStatus={setStatus(article.id)}
                />
              ))}
            </ul>
          ) : null}
        </section>
        <div className="seo-folds">
          {actions.checkEvidence && (
            <SpotCheck
              key={JSON.stringify([projectId, seo.websiteUrl])}
              website={seo.websiteUrl}
              changes={[...approved, ...closed]}
              check={actions.checkEvidence}
            />
          )}
          <details className="seo-fold">
            <summary>
              Weekly site audit
              {latest ? (
                <span className="note">
                  {latest.passed} of {latest.checked} checks passed
                </span>
              ) : null}
            </summary>
            <AuditCard seo={seo} timeZone={timeZone} />
          </details>
          {seo.searchConsole.status === "connected" ? (
            <details className="seo-fold">
              <summary>Your searches on Google</summary>
              <SearchConsoleCard seo={seo} />
            </details>
          ) : null}
          <details className="seo-fold">
            <summary>What people search for</summary>
            <KeywordSearch
              seo={seo}
              search={actions.searchKeywords}
              onSearched={refresh}
            />
          </details>
          {landingPages.length > 0 ? (
            <details className="seo-fold">
              <summary>
                Pages for competitor searches
                <span className="note">{landingPages.length}</span>
              </summary>
              <section className="card">
                <p className="muted">
                  Pages for people comparing you with a competitor, each with
                  the search in its heading and first paragraph. Publish one on
                  your site, then say where it is live: the search ad for that
                  search sends people there from then on.
                </p>
                <ul className="list">
                  {landingPages.map((page) => (
                    <LandingPage
                      key={page.id}
                      page={page}
                      markLive={markLive(page.id)}
                      setStatus={setStatus(page.id)}
                    />
                  ))}
                </ul>
              </section>
            </details>
          ) : null}
        </div>
      </div>
    </>
  );
}
