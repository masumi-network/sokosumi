"use client";

import type { CmoSeoEvidence, CmoSeoSuggestion } from "@sokosumi/core-client";
import { Download } from "lucide-react";
import { resultLine } from "../../lib/seo-briefing";
import { pageChangeCopy, withoutAuditIds } from "../../lib/seo-copy";
import {
  markdownToHtmlDocument,
  markdownWithFrontmatter,
  seoExportStem,
} from "../../lib/seo-export";
import { isSiteFix } from "../../lib/seo-next";
import { CopyButton } from "../copy-button";
import { DraftText } from "../draft-text";
import { StatusText } from "../status";
import { SubmitButton } from "../submit-button";
import { BeforeAfter } from "./seo-before-after";
import { day, intentWords, pagePath } from "./seo-research-format";
import { Wording } from "./seo-wording";

export type SeoStatus = "open" | "approved" | "done" | "dismissed";

const SOURCE: Record<CmoSeoEvidence["source"], string> = {
  keyword_research: "Keyword research",
  search_console: "Search Console",
  weekly_audit: "Weekly audit",
};

/** One number with what it is, for a search or a page. */
function evidenceText(e: CmoSeoEvidence): string {
  const on = e.keyword ? ` for "${e.keyword}"` : "";
  switch (e.metric) {
    case "searchVolume":
      return `${e.value} searches a month${on}`;
    case "difficulty":
      return `difficulty ${e.value} of 100`;
    case "intent":
      return `they want ${intentWords(e.value)}`;
    case "position":
      return `${/^\d/.test(e.value) ? "place " : ""}${e.value} on Google${on}`;
    case "clicks":
      return `${e.value} clicks${on}`;
    case "impressions":
      return `seen ${e.value} times${on}`;
    case "ctr":
      return `${e.value} clicked${on}`;
    case "auditIssue":
      return `did not pass the check "${withoutAuditIds(e.value)}"`;
  }
}

export function Evidence({ items }: { items: CmoSeoEvidence[] }) {
  if (items.length === 0) return null;
  const groups = new Map<string, CmoSeoEvidence[]>();
  for (const item of items) {
    const key = `${SOURCE[item.source]}, ${day(item.observedAt)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return (
    <ul className="seo-evidence">
      {[...groups].map(([source, group]) => (
        <li key={source} className="note">
          {group.map(evidenceText).join(" · ")}{" "}
          <span className="muted">({source})</span>
        </li>
      ))}
    </ul>
  );
}

function downloadFile(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function DownloadButtons({
  text,
  title,
  keyword,
}: {
  text: string;
  title: string;
  keyword?: string | null;
}) {
  const stem = seoExportStem(title);
  return (
    <>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={() =>
          downloadFile(
            markdownWithFrontmatter({ title, keyword, markdown: text }),
            `${stem}.md`,
            "text/markdown",
          )
        }
      >
        <Download size={14} aria-hidden="true" />
        Download Markdown
      </button>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={() =>
          downloadFile(
            markdownToHtmlDocument({ title, keyword, markdown: text }),
            `${stem}.html`,
            "text/html",
          )
        }
      >
        <Download size={14} aria-hidden="true" />
        Download HTML
      </button>
    </>
  );
}

/** A technical fix as the owner forwards it: what, where, and the audit's reasons. */
function forBuilder(change: CmoSeoSuggestion): string {
  const copy = pageChangeCopy(change);
  return [copy.title, change.pageUrl, copy.what, copy.why, copy.detail]
    .filter(Boolean)
    .join("\n\n");
}

export function PageChange({
  change,
  setStatus,
  approval = true,
  saveText,
}: {
  change: CmoSeoSuggestion;
  setStatus: (status: SeoStatus) => Promise<void>;
  /** False against a Core that knows no approval: the change goes straight to done. */
  approval?: boolean;
  /** Saves the owner's own wording; absent where the wording cannot change. */
  saveText?: (text: string) => Promise<string | null>;
}) {
  const copy = pageChangeCopy(change);
  const detail = copy.detail?.split("\n\n") ?? [];
  // A technical fix keeps the audit's words for whoever builds the site,
  // one click deeper, and copies whole.
  const technical = isSiteFix(change) && change.status === "open";
  if (technical)
    return (
      <li id={`seo-${change.id}`} className="li seo-item">
        <div className="grow stack-sm">
          <b>{copy.title}</b>
          <span className="note">{pagePath(change.pageUrl)}</span>
          <div>
            <CopyButton text={forBuilder(change)} label="Copy for them" />
          </div>
          <details>
            <summary className="note">What it says</summary>
            {[copy.what, copy.why, ...detail].filter(Boolean).map((part) => (
              <p key={part} className="note">
                {part}
              </p>
            ))}
            <Evidence items={change.evidence} />
          </details>
        </div>
        <div className="seo-actions">
          {approval ? (
            <form action={() => setStatus("approved")}>
              <SubmitButton className="button button-small">
                Approve
              </SubmitButton>
            </form>
          ) : null}
          <form action={() => setStatus("done")}>
            <SubmitButton
              className={
                approval
                  ? "button button-secondary button-small"
                  : "button button-small"
              }
            >
              Done
            </SubmitButton>
          </form>
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => setStatus("dismissed")}
          >
            Skip
          </button>
        </div>
      </li>
    );
  // A change that is live leads with what it did; its text is one click deeper.
  const live = change.status === "done" || change.status === "verified";
  const words =
    change.newText && change.currentText ? (
      <BeforeAfter change={change} newText={change.newText} />
    ) : change.newText ? (
      <div className="seo-copy">
        <span className="label">New text</span>
        <p>{change.newText}</p>
        <div>
          <CopyButton text={change.newText} label="Copy" />
        </div>
      </div>
    ) : (
      <p>{copy.what}</p>
    );
  return (
    <li id={`seo-${change.id}`} className="li seo-item">
      <div className="grow stack-sm">
        <b>{copy.title}</b>
        <span className="note">{pagePath(change.pageUrl)}</span>
        {live ? <p>{resultLine(change)}</p> : words}
        {saveText && change.status === "open" && change.newText ? (
          <Wording
            key={change.newText}
            text={change.newText}
            title={copy.title}
            save={saveText}
          />
        ) : null}
        <p className="note">{copy.why}</p>
        <details>
          <summary className="note">
            {live ? "What changed" : "More detail"}
          </summary>
          {live ? words : null}
          {change.newText ? <p className="note">{copy.what}</p> : null}
          {detail.map((part) => (
            <p key={part} className="note">
              {part}
            </p>
          ))}
          <Evidence items={change.evidence} />
        </details>
      </div>
      <div className="seo-actions">
        {change.status === "verified" && change.verifiedAt ? (
          <StatusText>
            Confirmed by the audit on {day(change.verifiedAt)}
          </StatusText>
        ) : change.status === "done" && change.doneAt ? (
          <>
            <StatusText>Done {day(change.doneAt)}</StatusText>
            <span className="note">The next weekly audit checks it.</span>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setStatus("open")}
            >
              Not done yet
            </button>
          </>
        ) : change.status === "approved" ? (
          <>
            <form action={() => setStatus("done")}>
              <SubmitButton className="button button-small">
                It's on my site
              </SubmitButton>
            </form>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setStatus("open")}
            >
              Take back
            </button>
          </>
        ) : (
          <>
            <form action={() => setStatus(approval ? "approved" : "done")}>
              <SubmitButton className="button button-small">
                {approval ? "Approve" : "Done"}
              </SubmitButton>
            </form>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setStatus("dismissed")}
            >
              Not this one
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function PublicationAddress({
  title,
  markLive,
  article = false,
}: {
  title: string;
  markLive: (url: string) => Promise<void>;
  article?: boolean;
}) {
  return (
    <form
      className="seo-search"
      action={async (form) => {
        const url = String(form.get("url") ?? "").trim();
        if (url) await markLive(url);
      }}
    >
      <input
        aria-label={`Where "${title}" is live`}
        name="url"
        type="url"
        placeholder="https://your-site.com/the-page"
        maxLength={500}
        required
      />
      <SubmitButton className="button button-small">
        {article ? "Verify article" : "It's live"}
      </SubmitButton>
    </form>
  );
}

export function Article({
  markLive,
  article,
  write,
  writeLabel = "Write it",
  setStatus,
}: {
  article: CmoSeoSuggestion;
  markLive: (url: string) => Promise<void>;
  write: () => Promise<void>;
  /** Among the things that wait on a yes, writing is the yes. */
  writeLabel?: string;
  setStatus: (status: SeoStatus) => Promise<void>;
}) {
  return (
    <li id={`seo-${article.id}`} className="li seo-item">
      <div className="grow stack-sm">
        <b>{article.title}</b>
        {article.keyword ? (
          <span className="note">For the search "{article.keyword}"</span>
        ) : null}
        <p className="note">{article.why}</p>
        <details>
          <summary className="note">
            {article.draft ? "Read the article" : "Outline and numbers"}
          </summary>
          <Evidence items={article.evidence} />
          <DraftText text={article.draft ?? article.body} />
        </details>
        {article.draft && article.status !== "verified" ? (
          <details>
            <summary className="note">Track a published article</summary>
            <p className="note">
              Paste its public address. I’ll check the text and show search
              activity in Results when available.
            </p>
            <PublicationAddress
              article
              title={article.title}
              markLive={markLive}
            />
          </details>
        ) : null}
      </div>
      <div className="seo-actions">
        {article.draft ? (
          <>
            <CopyButton text={article.draft} label="Copy" />
            <DownloadButtons
              text={article.draft}
              title={article.title}
              keyword={article.keyword}
            />
          </>
        ) : (
          <form action={write}>
            <SubmitButton className="button button-secondary button-small">
              {writeLabel}
            </SubmitButton>
          </form>
        )}
        {article.status === "verified" ? (
          <>
            <StatusText>Verified</StatusText>
            <span className="note">{pagePath(article.pageUrl)}</span>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setStatus("open")}
            >
              Reopen
            </button>
          </>
        ) : article.status === "done" ? (
          <StatusText>Published</StatusText>
        ) : (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => setStatus(article.draft ? "done" : "dismissed")}
          >
            {article.draft
              ? "Mark published"
              : writeLabel === "Write it"
                ? "Skip"
                : "Not this one"}
          </button>
        )}
      </div>
    </li>
  );
}

/** Where a source stands, as its site's name. */
function sourceSite(url: string): string {
  return URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;
}

/**
 * A page for a search that names a competitor: its words to copy, what it
 * says about the competitor with the competitor's own words, and where the
 * owner says it is live.
 */
export function LandingPage({
  page,
  markLive,
  setStatus,
}: {
  page: CmoSeoSuggestion;
  markLive: (url: string) => Promise<void>;
  setStatus: (status: SeoStatus) => Promise<void>;
}) {
  const live = page.status !== "open" && page.pageUrl;
  return (
    <li id={`seo-${page.id}`} className="li seo-item">
      <div className="grow stack-sm">
        <b>{page.title}</b>
        {page.keyword ? (
          <span className="note">For the search "{page.keyword}"</span>
        ) : null}
        <p className="note">{page.why}</p>
        <Evidence items={page.evidence} />
        <details>
          <summary className="note">Read the page</summary>
          <DraftText text={page.draft ?? ""} />
        </details>
        {page.sources.length > 0 ? (
          <details>
            <summary className="note">
              What it says about them, and where they say it
            </summary>
            <ul className="list">
              {page.sources.map((source) => (
                <li key={`${source.sourceUrl}${source.quote}`} className="li">
                  <span className="grow stack-sm">
                    <span>{source.text}</span>
                    <span className="note">
                      "{source.quote}" (
                      <a
                        href={source.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {sourceSite(source.sourceUrl)}
                      </a>
                      )
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {live ? null : (
          <PublicationAddress title={page.title} markLive={markLive} />
        )}
      </div>
      <div className="seo-actions">
        {page.draft ? (
          <>
            <CopyButton text={page.draft} label="Copy" />
            <DownloadButtons
              text={page.draft}
              title={page.title}
              keyword={page.keyword}
            />
          </>
        ) : null}
        {live ? (
          <>
            <StatusText>Live</StatusText>
            <span className="note">{pagePath(page.pageUrl)}</span>
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setStatus("open")}
            >
              Not live yet
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => setStatus("dismissed")}
          >
            Skip
          </button>
        )}
      </div>
    </li>
  );
}
