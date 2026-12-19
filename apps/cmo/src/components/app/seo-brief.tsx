import type { CmoSeo, CmoSeoBrief, CmoSeoOutcome } from "@sokosumi/core-client";
import { withoutAuditIds } from "../../lib/seo-copy";
import { SubmitButton } from "../submit-button";
import { day, pagePath } from "./seo-research-format";

function searchDay(value: Date) {
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function resultText(change: CmoSeoOutcome) {
  if (!change.verifiedAt)
    return "Marked done. Waiting for the next site check.";
  if (change.article) {
    const search = change.search;
    return search
      ? `Verified article. Google showed this page ${search.impressions} times and recorded ${search.clicks} clicks for the top searches it reported from ${search.from} to ${search.to}.`
      : "Verified article. No complete search period with reported queries yet.";
  }
  const result = change.verdict;
  if (!result)
    return change.readyOn
      ? `Live. Search data expected from ${searchDay(change.readyOn)}.`
      : "Live. No measured result yet.";
  if (result.outcome === "effect detected" && result.direction)
    return result.controlled
      ? `This page performed ${result.direction === "up" ? "better" : "worse"} on Google than a similar page over the same period.`
      : `Search traffic moved ${result.direction} after this change. Other changes may have contributed.`;
  if (result.outcome === "not crawled after change")
    return "Live. Google has not revisited the page yet.";
  if (result.outcome === "change not confirmed")
    return "The site check passed, but the measurement could not confirm the change.";
  if (result.outcome === "no effect detected")
    return "Live. No clear change in search traffic.";
  return "Live. There is too little evidence to tell what changed.";
}

export function SearchOutcomes({ outcomes }: { outcomes?: CmoSeoOutcome[] }) {
  if (!outcomes?.length) return null;
  return (
    <section className="card">
      <h3>What changed on your site</h3>
      <ul className="list">
        {outcomes.map((change) => (
          <li className="li seo-item" key={change.suggestionId}>
            <div className="grow stack-sm">
              <b>{withoutAuditIds(change.title)}</b>
              <span className="note">
                {pagePath(change.pageUrl)} · {day(change.doneAt)}
              </span>
              <p>{resultText(change)}</p>
              {change.organic && (
                <div className="stack-sm">
                  <b>Visits from organic search</b>
                  <span className="note">
                    Google Analytics · {change.organic.from} to{" "}
                    {change.organic.to}
                  </span>
                  <p>
                    {change.organic.sessions} sessions ·{" "}
                    {change.organic.keyEvents} key events
                    {change.organic.signups !== undefined &&
                      ` · Sign-ups ${change.organic.signups}`}
                    {change.organic.purchases !== undefined &&
                      ` · Purchases ${change.organic.purchases}`}
                  </p>
                  <span className="note">
                    These sessions started on this page. The counts don’t
                    establish what caused them.
                  </span>
                </div>
              )}
              {change.verdict?.windowStart && change.verdict.windowEnd ? (
                <span className="note">
                  Measured from {searchDay(change.verdict.windowStart)} to{" "}
                  {searchDay(change.verdict.windowEnd)}
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SearchBrief({
  seo,
  brief,
  compose,
  dismiss,
}: {
  seo: CmoSeo;
  brief: CmoSeoBrief;
  compose?: (text: string) => void;
  dismiss: (id: string) => Promise<void>;
}) {
  const work = [...seo.pageChanges, ...seo.articles, ...seo.landingPages];
  const choices = brief.decisions.map((item, index) => {
    const id = item.suggestionId;
    const linked = work.find((row) => row.id === id && row.status === "open");
    const reference = `Read my SEO recommendations from ${day(brief.observedAt)}. Match option ${index + 1} (reference ${id ?? brief.observationId}) against the current list first. If it changed, ask which option I mean.`;
    const canDraft =
      !linked &&
      id &&
      item.pageUrl &&
      item.key.startsWith("opportunity:") &&
      (item.kind === "edit" || item.kind === "content");
    return (
      <li className="li seo-item" key={item.key}>
        <div className="grow stack-sm">
          {index || brief.thesis ? (
            <>
              <b>{withoutAuditIds(item.title)}</b>
              <p>{withoutAuditIds(item.why)}</p>
            </>
          ) : null}
          <span className="note">
            {item.pageUrl ? `${pagePath(item.pageUrl)} · ` : ""}Site check on{" "}
            {day(brief.observedAt)}
          </span>
          {item.nextCheck ? (
            <p className="note">
              Next check · {withoutAuditIds(item.nextCheck)}
            </p>
          ) : null}
          {item.evidence.length || item.alternative ? (
            <details>
              <summary className="note">Why this matters</summary>
              {item.evidence.map((line) => (
                <p className="note" key={line}>
                  {withoutAuditIds(line)}
                </p>
              ))}
              {item.alternative ? (
                <p className="note">
                  Another option · {withoutAuditIds(item.alternative)}
                </p>
              ) : null}
            </details>
          ) : null}
        </div>
        <div className="seo-actions">
          {linked ? (
            <a className="button button-small" href={`#seo-${linked.id}`}>
              {linked.kind === "landing_page"
                ? "Review page"
                : linked.kind === "article"
                  ? "Review article"
                  : linked.newText
                    ? "Review wording"
                    : "See the fix"}
            </a>
          ) : null}
          {compose && canDraft ? (
            <button
              type="button"
              className="button button-small"
              onClick={() =>
                compose(
                  `${reference} Prepare one edit for my review using this suggestion ID. Verify the current wording on that page and show the before and after. Reuse an existing draft. If evidence is missing, explain what you need. Do not publish, spend or mark it done.`,
                )
              }
            >
              Draft wording
            </button>
          ) : null}
          {compose ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() =>
                compose(
                  `${reference} Talk me through the choice, what can wait and how to check the result. Advice only.`,
                )
              }
            >
              Talk it through
            </button>
          ) : null}
          {id && !linked && item.key.startsWith("opportunity:") ? (
            <form action={() => dismiss(id)}>
              <SubmitButton className="button button-ghost button-small">
                Not for us
              </SubmitButton>
            </form>
          ) : null}
        </div>
      </li>
    );
  });
  return (
    <section className="card">
      <h3>Where to start</h3>
      <ol className="list">{choices[0]}</ol>
      {choices.length > 1 ? (
        <details>
          <summary className="note">
            Other recommendations ({choices.length - 1})
          </summary>
          <ol className="list" start={2}>
            {choices.slice(1)}
          </ol>
        </details>
      ) : null}
      {brief.alternative ? (
        <p className="note">
          What can wait · {withoutAuditIds(brief.alternative)}
        </p>
      ) : null}
      {brief.revisit ? (
        <p className="note">
          When to reconsider · {withoutAuditIds(brief.revisit)}
        </p>
      ) : null}
    </section>
  );
}
