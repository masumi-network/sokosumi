"use client";

import type { CmoSeo, CmoSeoSuggestion } from "@sokosumi/core-client";
import { useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { withoutAuditIds } from "../../lib/seo-copy";
import { DraftText } from "../draft-text";
import { FormField } from "../form-field";
import { SubmitButton } from "../submit-button";
import { Evidence } from "./seo-items";
import { day, pagePath } from "./seo-research-format";

const changes = (count: number) =>
  count === 1 ? "1 change" : `${count} changes`;

/** The bigger calls from the audit: to think about, not to click through. */
export function Ideas({
  ideas,
  dismiss,
  talk,
}: {
  ideas: CmoSeoSuggestion[];
  dismiss: (id: string) => Promise<void>;
  /** Opens the chat with the idea in the box, where there is a chat. */
  talk?: (text: string) => void;
}) {
  if (ideas.length === 0) return null;
  return (
    <section className="card">
      <h3>Ideas to think about</h3>
      <p className="muted">Bigger calls {AGENT_NAME} will not make for you.</p>
      <ul className="list">
        {ideas.map((idea) => {
          const title = withoutAuditIds(idea.title);
          return (
            <li key={idea.id} className="li seo-item">
              <div className="grow stack-sm">
                <b>{title}</b>
                {idea.pageUrl ? (
                  <span className="note">{pagePath(idea.pageUrl)}</span>
                ) : null}
                <p className="note">{idea.why}</p>
                {idea.body || idea.draft || idea.evidence.length > 0 ? (
                  <details>
                    <summary className="note">More detail</summary>
                    {idea.body ? <p className="note">{idea.body}</p> : null}
                    {idea.draft ? <DraftText text={idea.draft} /> : null}
                    <Evidence items={idea.evidence} />
                  </details>
                ) : null}
              </div>
              <div className="seo-actions">
                {talk ? (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() =>
                      talk(`Let's talk about this SEO idea: "${title}"`)
                    }
                  >
                    Talk it through
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button button-ghost button-small"
                  onClick={() => dismiss(idea.id)}
                >
                  Not for us
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Who puts the approved changes on the site, and the one email that hands
 * them over. The email holds a link, never the changes.
 */
export function SiteBuilderHandoff({
  builder,
  count,
  save,
  send,
}: {
  builder: NonNullable<CmoSeo["siteBuilder"]>;
  count: number;
  save: (
    name: string | null,
    email: string | null,
    /** True makes a new link: the one sent before stops opening. */
    newLink?: boolean,
  ) => Promise<string | null>;
  send: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!builder.email || editing)
    return (
      <form
        className="stack-sm"
        action={async (form) => {
          const name = String(form.get("builderName") ?? "").trim();
          const email = String(form.get("builderEmail") ?? "").trim();
          const failed = await save(name || null, email || null);
          setError(failed);
          if (!failed) setEditing(false);
        }}
      >
        <b>Does someone else build your site?</b>
        <p className="note">
          {AGENT_NAME} sends them one short email with a link to the changes you
          approved. Anyone who has the link can read them.
        </p>
        <FormField
          id="seo-builder-name"
          name="builderName"
          label="Their name"
          defaultValue={builder.name ?? ""}
          autoComplete="off"
          maxLength={120}
        />
        <FormField
          id="seo-builder-email"
          name="builderEmail"
          label="Their email"
          type="email"
          defaultValue={builder.email ?? ""}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          {...(builder.email && {
            hint: "A new email address makes the old link stop working.",
          })}
          {...(error && { error })}
        />
        <div className="seo-actions">
          <SubmitButton className="button button-secondary button-small">
            Save
          </SubmitButton>
          {editing ? (
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          ) : null}
        </div>
      </form>
    );
  return (
    <div className="stack-sm">
      <p>
        <b>{builder.name ?? builder.email}</b> builds your site
        {builder.name ? ` (${builder.email})` : ""}.{" "}
        {builder.sentAt ? `Last sent ${day(builder.sentAt)}.` : ""}
      </p>
      <div className="seo-actions">
        {count > 0 ? (
          <form action={send}>
            <SubmitButton className="button button-secondary button-small">
              Send {changes(count)} to {builder.name ?? "them"}
            </SubmitButton>
          </form>
        ) : null}
        <a
          className="button button-ghost button-small"
          href={builder.shareUrl}
          target="_blank"
          rel="noreferrer"
        >
          See what they see
        </a>
        <button
          type="button"
          className="button button-ghost button-small"
          onClick={() => setEditing(true)}
        >
          Change
        </button>
      </div>
      <p className="note">
        They get one short email with a link to the list. Their reply goes to
        your own email address.
      </p>
      <details>
        <summary className="note">Stop the link</summary>
        <p className="note">
          Anyone who has the link can read the list. A new link makes the old
          one stop opening, also the one in the email you sent. Send it again
          after, so {builder.name ?? "they"} can still open the list.
        </p>
        <form
          action={async () => {
            setError(await save(builder.name, builder.email, true));
          }}
        >
          <SubmitButton className="button button-ghost button-small">
            Make a new link
          </SubmitButton>
        </form>
        {error ? (
          <p className="note" role="alert">
            {error}
          </p>
        ) : null}
      </details>
    </div>
  );
}

/** What runs without the owner: the audit, the handoff, the 28-day waits. */
export function OnIt({
  seo,
  approved,
  measuring,
  schedule,
}: {
  seo: CmoSeo;
  approved: number;
  measuring: number;
  /** When the audit runs next; null while it is not running at all. */
  schedule: React.ReactNode;
}) {
  const builder = seo.siteBuilder;
  const who = builder?.name ?? builder?.email;
  const lines = [
    schedule ? <li key="audit">{schedule}</li> : null,
    approved === 0 ? null : builder?.sentAt && who ? (
      <li key="site">
        Waiting on {who}: {changes(approved)} approved, link last sent on{" "}
        {day(builder.sentAt)}. The weekly audit sees when{" "}
        {approved === 1 ? "it is" : "they are"} on your site.
      </li>
    ) : (
      <li key="site">
        {changes(approved)} approved and not on your site yet. The weekly audit
        sees when {approved === 1 ? "it is" : "they are"}.
      </li>
    ),
    measuring > 0 ? (
      <li key="measuring">
        Measuring {changes(measuring)}. Each gets 28 days before {AGENT_NAME}{" "}
        compares the clicks.
      </li>
    ) : null,
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return (
    <section className="card">
      <h3>{AGENT_NAME} is on it</h3>
      <ul className="seo-on-it">{lines}</ul>
    </section>
  );
}
