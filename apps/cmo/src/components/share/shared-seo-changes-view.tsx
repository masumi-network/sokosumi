import "./shared-strategy.css";

import type { SharedCmoSeoChanges } from "@sokosumi/core-client";
import { withoutAuditIds } from "../../lib/seo-copy";
import { CopyButton } from "../copy-button";
import { Logo } from "../logo";

type Change = SharedCmoSeoChanges["changes"][number];

const ELEMENT: Record<NonNullable<Change["element"]>, string> = {
  title: "Page title",
  description: "Page description",
  heading: "Heading",
  text: "Text on the page",
};

/** Only a web address becomes a link: the page is public and the data is not ours. */
function webUrl(raw: string | null): string | null {
  const url = raw ? URL.parse(raw) : null;
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.toString()
    : null;
}

/**
 * The approved changes as the person who builds the site reads them: where,
 * what it says now, and the exact text to put there. No reasons and no
 * numbers: those stay with the owner.
 */
export function SharedSeoChangesView({ data }: { data: SharedCmoSeoChanges }) {
  const count = data.changes.length;
  const total = Math.max(data.total ?? count, count);
  return (
    <div className="share-page">
      <header className="shared-head">
        <div className="shared-head-inner">
          <div className="share-brand">
            <a href="https://www.cmo.xyz" aria-label="CMO.XYZ">
              <Logo lockup="stacked" />
            </a>
            <span className="tag">Website changes</span>
          </div>
        </div>
      </header>
      <main className="share-main">
        <div className="share-intro">
          <h1 className="share-intro-title">
            Website changes for {data.businessName}
          </h1>
        </div>
        <p className="muted">
          {count === 0
            ? "Nothing is waiting right now. Every approved change is on the site."
            : `${data.businessName} approved ${total === 1 ? "this change" : `these ${total} changes`}. Each one drops off this list once it is on the site.`}
        </p>
        {total > count ? (
          <p className="note">
            This page lists the first {count}. The rest show up as these drop
            off.
          </p>
        ) : null}
        <ol className="list">
          {data.changes.map((change) => {
            const href = webUrl(change.pageUrl);
            return (
              <li key={change.id} className="li seo-item">
                <div className="grow stack-sm">
                  <b>{withoutAuditIds(change.title)}</b>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {href}
                    </a>
                  ) : null}
                  {change.note ? <p>{withoutAuditIds(change.note)}</p> : null}
                  {change.currentText ? (
                    <div className="seo-copy">
                      <span className="label">
                        {change.element
                          ? `${ELEMENT[change.element]} now`
                          : "Now"}
                      </span>
                      <p>{change.currentText}</p>
                    </div>
                  ) : null}
                  {change.newText ? (
                    <div className="seo-copy">
                      <span className="label">
                        {change.element
                          ? `${ELEMENT[change.element]}, change to`
                          : "Change to"}
                      </span>
                      <p>{change.newText}</p>
                      <div>
                        <CopyButton text={change.newText} label="Copy" />
                      </div>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </main>
    </div>
  );
}
