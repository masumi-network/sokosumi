"use client";

import type {
  CmoSeoSuggestion,
  CmoSpotCheckInput,
  CmoSpotCheckResult,
} from "@sokosumi/core-client";
import { useId, useState } from "react";
import { SubmitButton } from "../submit-button";

export type CheckEvidence = (
  input: CmoSpotCheckInput,
) => Promise<CmoSpotCheckResult | null>;

const goal = {
  learn: "Learn",
  compare: "Compare",
  buy: "Buy",
  support: "Get support",
};
const sourceNotes = {
  present: "The file contains the phrase.",
  absent: "The file doesn’t contain the phrase.",
  unavailable:
    "Couldn’t read this file. Check the path, size and your GitHub connection.",
  unverified:
    "The homepage didn’t confirm a public link to this repository. No GitHub request was made.",
  not_requested: "",
};

const auditNotes = {
  share:
    "Shares only sanitized differences: intended goal, product category, whether the source has the phrase, styling and search goal. No raw file, search terms or brand text. Kept up to 7 days, replacing your earlier one for this page. It needs the audit to use this exact URL, so a redirect can prevent the comparison. Your next matching full audit in this project can use it, and anyone who sees its reports, including the PDF, can read it. The audit doesn’t access your private file again. It can check a public README automatically if your homepage links one repository and that repository links back to your site.",
  withdraw:
    "Withdraws a share still waiting for an audit. Findings already released in a report can’t be recalled. No private file or Search Console data is read.",
};
type AuditChoice = "private" | keyof typeof auditNotes;

function Results({
  result,
  request,
}: {
  result: CmoSpotCheckResult;
  request: CmoSpotCheckInput;
}) {
  const { html, search } = result;
  const seo = request.purpose === "seo";
  if (request.withdrawAuditShare)
    return (
      <p>
        {result.auditShareWithdrawn === true
          ? "Your pending share for this page was withdrawn."
          : "Nothing was withdrawn. There may be no pending share for this page."}{" "}
        Findings already released in a report can’t be recalled.
      </p>
    );
  return (
    <div className="stack-sm">
      <strong>
        “{result.phrase}” on {result.page}
      </strong>
      {request.shareWithNextAudit && (
        <p>
          {result.sharedWithNextAudit === true
            ? "Comparison saved for your next matching full audit."
            : "This comparison wasn’t saved. An older approval may still be active; you can withdraw it."}
        </p>
      )}
      {seo && request.intent && <p>Intended goal · {goal[request.intent]}</p>}
      {request.source && (
        <p>
          GitHub · {request.source.repository}/{request.source.file} ·{" "}
          {sourceNotes[result.repository]}
        </p>
      )}
      {html && (
        <>
          <strong>What the server sent before JavaScript ran</strong>
          <p>Title · {html.title || "Missing"}</p>
          <p>Description · {html.description || "Missing"}</p>
          <p>Main heading · {html.heading || "Missing"}</p>
          <p>
            Phrase found in{" "}
            {[
              html.inTitle && "title",
              html.inHeading && "main heading",
              html.inDescription && "description",
              html.inBody && "body",
            ]
              .filter(Boolean)
              .join(", ") || "none of these places"}
            .
          </p>
          {seo && (
            <p>Likely goal · {html.intent ? goal[html.intent] : "Unclear"}</p>
          )}
        </>
      )}
      {seo &&
        request.searchConsole &&
        (!search ? (
          <p>
            Search Console data unavailable. Check your Google audit access and
            page address.
          </p>
        ) : (
          <>
            <strong>
              Search Console · {search.from} to {search.to}
            </strong>
            {search.totals ? (
              <p>{metrics(search.totals)}</p>
            ) : (
              <p>No page totals reported.</p>
            )}
            {search.queries.length ? (
              <>
                <p className="note">
                  Up to ten searches. Google can omit some, so these may not add
                  up to the page totals.
                </p>
                <ul className="list">
                  {search.queries.map((q) => (
                    <li key={q.query}>
                      <b>{q.query}</b> {q.intent && " · " + goal[q.intent]}
                      {q.matches && " · contains phrase"}
                      <br />
                      {metrics(q)}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No searches reported for this page.</p>
            )}
          </>
        ))}
      {result.observations.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {seo && (
        <p className="note">
          Goals are estimates from English wording. Search data can predate the
          current page.
        </p>
      )}
    </div>
  );
}

function metrics(row: {
  clicks: number;
  impressions: number;
  position: number | null;
}) {
  const ctr = row.impressions
    ? " · " + ((100 * row.clicks) / row.impressions).toFixed(1) + "% click rate"
    : "";
  return (
    row.clicks +
    " clicks · " +
    row.impressions +
    " impressions" +
    ctr +
    (row.position === null
      ? ""
      : " · average position " + row.position.toFixed(1))
  );
}

export function SpotCheck({
  check,
  website,
  brand,
  changes = [],
}: {
  check: CheckEvidence;
  website: string;
  brand?: string;
  changes?: CmoSeoSuggestion[];
}) {
  const seo = brand === undefined;
  const [picked, setPicked] = useState("");
  const choices = changes.filter(
    (change) => change.pageUrl && (change.keyword || change.newText),
  );
  const selected = choices.find((change) => change.id === picked);
  const [shown, setShown] = useState<{
    request: CmoSpotCheckInput;
    result: CmoSpotCheckResult;
  } | null>(null);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [includeSearch, setIncludeSearch] = useState(false);
  const [audit, setAudit] = useState<AuditChoice>("private");
  const [error, setError] = useState("");
  const noteId = useId();
  const withdraw = audit === "withdraw";
  // A choice made for one target or permission never carries to another.
  function revokePrivate() {
    setAllowPrivate(false);
    setAudit("private");
  }
  const label = seo
    ? "Check a page’s search intent"
    : "Check a brand claim against GitHub";
  async function submit(data: FormData) {
    setAllowPrivate(false);
    setIncludeSearch(false);
    setAudit("private");
    setShown(null);
    setError("");
    const choice = data.get("audit");
    const withdrawing = choice === "withdraw";
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const repository = text("repository")
      .replace(/^https:\/\/github\.com\//i, "")
      .replace(/\/$/, "");
    // A withdrawal compares nothing, but the request still needs a phrase.
    const phrase = withdrawing ? "withdraw" : text("phrase");
    const file = text("file");
    if (
      !withdrawing &&
      (!seo || data.has("private") || repository) &&
      (!/^[\w-]+\/[\w.-]+$/.test(repository) || !file)
    ) {
      setError(
        "Enter a GitHub repository like company/website and a file path.",
      );
      return;
    }
    const source = {
      repository,
      file,
      access: data.has("private")
        ? ("authorize_once" as const)
        : ("public" as const),
    };
    const intent = text("intent") as keyof typeof goal;
    const consent = {
      ...(choice === "share" && { shareWithNextAudit: true as const }),
      ...(withdrawing && { withdrawAuditShare: true as const }),
    };
    const request: CmoSpotCheckInput = seo
      ? {
          purpose: "seo",
          phrase,
          page: text("page"),
          searchConsole: !withdrawing && data.has("searchConsole"),
          ...(intent && !withdrawing && { intent }),
          ...(repository && !withdrawing && { source }),
          ...consent,
        }
      : {
          purpose: "brand",
          phrase,
          ...(!withdrawing && { source }),
          ...consent,
        };
    const result = await check(request).catch(() => null);
    if (result) setShown({ request, result });
    else
      setError(
        "Couldn’t run this check. Check the site address, phrase and file path.",
      );
  }
  return (
    <details className="seo-fold">
      <summary>{label}</summary>
      <div className="card">
        {choices.length > 0 && (
          <label className="field">
            Start from an approved or live page change
            <select
              className="video-setting-select"
              value={picked}
              onChange={(event) => {
                setPicked(event.target.value);
                setIncludeSearch(false);
                revokePrivate();
                setShown(null);
                setError("");
              }}
            >
              <option value="">Enter a page and phrase</option>
              {choices.map((change) => (
                <option key={change.id} value={change.id}>
                  {change.title} · {change.pageUrl}
                </option>
              ))}
            </select>
          </label>
        )}
        <form
          key={picked}
          className="stack-sm"
          aria-label={label}
          action={submit}
          // Keep the target for a recheck. Submit clears both permissions explicitly.
          onReset={(event) => event.preventDefault()}
        >
          {seo && (
            <label className="field">
              Page on your site
              <input
                type="url"
                required
                name="page"
                onChange={() => {
                  revokePrivate();
                  setIncludeSearch(false);
                }}
                defaultValue={selected?.pageUrl ?? website}
              />
            </label>
          )}
          <label className="field">
            {seo
              ? "Phrase the page should answer"
              : "Brand name or phrase from your Brand Brain"}
            <input
              required={!withdraw}
              minLength={withdraw ? undefined : 2}
              maxLength={140}
              name="phrase"
              onChange={revokePrivate}
              defaultValue={
                brand ?? (selected?.keyword || selected?.newText?.slice(0, 140))
              }
              placeholder="e.g. team pricing"
            />
          </label>
          {seo && (
            <>
              <label className="field">
                What should visitors do?
                <select
                  className="video-setting-select"
                  name="intent"
                  onChange={revokePrivate}
                >
                  <option value="">Check wording only</option>
                  {Object.entries(goal).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  name="searchConsole"
                  checked={includeSearch}
                  disabled={withdraw}
                  onChange={(event) => {
                    setIncludeSearch(event.target.checked);
                    setAudit("private");
                  }}
                />{" "}
                Include my Search Console data for this page
              </label>
            </>
          )}
          <label className="field">
            GitHub repository{seo ? " (optional)" : ""}
            <input
              onChange={revokePrivate}
              name="repository"
              required={!seo && !withdraw}
              placeholder="company/website"
              autoComplete="off"
            />
          </label>
          <label className="field">
            File on the default branch
            <input
              onChange={revokePrivate}
              name="file"
              defaultValue="README.md"
              autoComplete="off"
            />
          </label>
          <p className="note">
            Use a public repository linked from your homepage or authorize a
            private file below. Choose a Markdown or page file up to 128 KB.
          </p>
          <label>
            <input
              type="checkbox"
              name="private"
              checked={allowPrivate}
              disabled={withdraw}
              onChange={(event) => {
                setAllowPrivate(event.target.checked);
                setAudit("private");
              }}
            />{" "}
            Allow this project to check just this file once using my connected
            GitHub account
          </label>
          <p className="note">
            Only you see this result. The check compares wording and doesn’t
            change your site or Brand Brain.
          </p>
          <label className="field">
            Next full audit
            <select
              className="video-setting-select"
              name="audit"
              value={audit}
              aria-describedby={audit === "private" ? undefined : noteId}
              onChange={(event) => {
                const next = event.target.value as AuditChoice;
                setAudit(next);
                if (next === "withdraw") {
                  setAllowPrivate(false);
                  setIncludeSearch(false);
                }
              }}
            >
              <option value="private">Keep this check private</option>
              <option value="share">Share comparison with next audit</option>
              <option value="withdraw">Withdraw shared comparison</option>
            </select>
          </label>
          {audit !== "private" && (
            <p id={noteId} className="note">
              {auditNotes[audit]}
            </p>
          )}
          <div>
            <SubmitButton className="button button-secondary button-small">
              Run check
            </SubmitButton>
          </div>
        </form>
        {error && <p role="alert">{error}</p>}
        <div aria-live="polite" style={{ overflowWrap: "anywhere" }}>
          {shown && <Results {...shown} />}
        </div>
      </div>
    </details>
  );
}
