"use client";

import type {
  CmoNewsletterImportResponse,
  CmoNewsletterState,
  NewsletterIssue,
} from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import {
  formatNewsletterRate,
  type NewsletterActions,
  type NewsletterConsent,
  newsletterBlocksToMarkdown,
  newsletterLead,
} from "../../lib/newsletter";
import { PageLead } from "./page-lead";

interface NewsletterPageProps {
  focusIssue?: string | null;
  focusRequest?: number;
  actions: NewsletterActions;
  onListSizeChange?: () => void;
}

function issueStatusLabel(status: NewsletterIssue["status"]): string {
  switch (status) {
    case "DRAFT":
      return "Draft";
    case "NEEDS_APPROVAL":
      return "Ready to send";
    case "SCHEDULED":
      return "Scheduled";
    case "SENDING":
      return "Sending";
    case "SENT":
      return "Sent";
    case "FAILED":
      return "Failed";
    case "CANCELED":
      return "Canceled";
  }
}

function formatDateTime(value: Date | string | null, timeZone: string): string {
  if (!value) return "";
  try {
    return new Date(value).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    });
  } catch {
    return new Date(value).toLocaleString("en-GB");
  }
}

export function NewsletterPage({
  focusIssue,
  focusRequest,
  actions,
  onListSizeChange,
}: NewsletterPageProps) {
  const {
    value: data,
    setValue: setData,
    failed,
    reload,
  } = useLoaded(actions.loadNewsletter);

  useScrollIntoViewWhen(
    () => document.getElementById("issue-" + focusIssue),
    !!data && !!focusIssue,
    { block: "center", resetKey: focusRequest },
  );

  if (failed && !data) {
    return (
      <>
        <PageLead kicker="Newsletter" title="Could not load your newsletter." />
        <div className="page-body">
          <section className="card stack-sm">
            <p className="muted">Try again in a moment.</p>
            <div>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={reload}
              >
                Retry
              </button>
            </div>
          </section>
        </div>
      </>
    );
  }

  if (!data) {
    return <PageLead kicker="Newsletter" title="Loading newsletter..." />;
  }

  return (
    <NewsletterLoaded
      data={data}
      actions={actions}
      onUpdate={(next) => {
        setData(next);
        onListSizeChange?.();
      }}
    />
  );
}

function NewsletterLoaded({
  data,
  actions,
  onUpdate,
}: {
  data: CmoNewsletterState;
  actions: NewsletterActions;
  onUpdate: (next: CmoNewsletterState) => void;
}) {
  const canEdit = data.viewerCanManage && !data.isTestCopy;
  const senderReady =
    data.sendingDomain.sendingDomain?.status === "VERIFIED" ||
    data.sendingDomain.fallbackAvailable;

  return (
    <>
      <PageLead {...newsletterLead(data)} />
      <div className="page-body">
        {data.isTestCopy ? (
          <section className="card" role="status">
            <p className="muted">
              This is a test copy. Newsletter setup, subscriber confirmations,
              and sending are disabled here so no real email goes out.
            </p>
          </section>
        ) : null}

        {!data.viewerCanManage ? (
          <section className="card" role="status">
            <p className="muted">
              Only an owner or admin can change newsletter settings, import
              subscribers, or send issues.
            </p>
          </section>
        ) : null}

        <SettingsSection
          data={data}
          canEdit={canEdit}
          saveSettings={actions.saveSettings}
          onUpdate={onUpdate}
        />

        {data.newsletter ? (
          <>
            <SendingDomainSection
              data={data}
              canEdit={canEdit}
              setSendingDomain={actions.setSendingDomain}
              verifySendingDomain={actions.verifySendingDomain}
              onUpdate={onUpdate}
            />

            {data.analytics && data.analytics.sent > 0 ? (
              <section className="card" aria-label="Newsletter performance">
                <h3>Last 30 days</h3>
                <div className="grid4">
                  <div className="kpi">
                    <span className="label">Sent</span>
                    <span className="v num">
                      {data.analytics.sent.toLocaleString("en-US")}
                    </span>
                  </div>
                  <div className="kpi">
                    <span className="label">Open rate</span>
                    <span className="v num">
                      {formatNewsletterRate(data.analytics.openRate)}
                    </span>
                    <span className="note">
                      {data.analytics.uniqueOpens.toLocaleString("en-US")} opens
                    </span>
                  </div>
                  <div className="kpi">
                    <span className="label">Click rate</span>
                    <span className="v num">
                      {formatNewsletterRate(data.analytics.clickRate)}
                    </span>
                    <span className="note">
                      {data.analytics.uniqueClicks.toLocaleString("en-US")}{" "}
                      clicks
                    </span>
                  </div>
                  <div className="kpi">
                    <span className="label">Unsubscribes</span>
                    <span className="v num">
                      {data.analytics.unsubscribes.toLocaleString("en-US")}
                    </span>
                  </div>
                </div>
              </section>
            ) : null}

            <IssuesSection
              data={data}
              canEdit={canEdit}
              senderReady={senderReady}
              actions={actions}
              onUpdate={onUpdate}
            />

            <SubscribersSection
              data={data}
              canEdit={canEdit}
              actions={actions}
              onUpdate={onUpdate}
            />
          </>
        ) : null}
      </div>
    </>
  );
}

function SettingsSection({
  data,
  canEdit,
  saveSettings,
  onUpdate,
}: {
  data: CmoNewsletterState;
  canEdit: boolean;
  saveSettings: NewsletterActions["saveSettings"];
  onUpdate: (next: CmoNewsletterState) => void;
}) {
  const configured = data.newsletter !== null;
  const [editing, setEditing] = useState(!configured);
  const [name, setName] = useState(data.newsletter?.name ?? data.defaultName);
  const [senderName, setSenderName] = useState(
    data.newsletter?.senderName ?? data.defaultSenderName,
  );
  const [replyTo, setReplyTo] = useState(
    data.newsletter?.replyTo ?? data.defaultReplyTo ?? "",
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (configured && !editing) {
    return (
      <section className="card">
        <div className="li">
          <span className="grow">
            <b>{data.newsletter?.name}</b>
            <br />
            <span className="note">
              From {data.newsletter?.senderName} · Reply-to{" "}
              {data.newsletter?.replyTo}
            </span>
          </span>
          {canEdit ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                setName(data.newsletter?.name ?? data.defaultName);
                setSenderName(
                  data.newsletter?.senderName ?? data.defaultSenderName,
                );
                setReplyTo(
                  data.newsletter?.replyTo ?? data.defaultReplyTo ?? "",
                );
                setError(null);
                setEditing(true);
              }}
            >
              Edit settings
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="card stack-sm">
      <h3>{configured ? "Newsletter settings" : "Set up your newsletter"}</h3>
      <form
        className="stack-sm"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canEdit) return;
          setPending(true);
          setError(null);
          try {
            const result = await saveSettings({
              name: name.trim(),
              senderName: senderName.trim(),
              replyTo: replyTo.trim(),
            });
            if (result.error || !result.state) {
              setError(result.error ?? "Could not save newsletter settings.");
              return;
            }
            onUpdate(result.state);
            setEditing(false);
          } catch {
            setError("Could not save newsletter settings. Try again.");
          } finally {
            setPending(false);
          }
        }}
      >
        <div className="stack-sm">
          <label className="label" htmlFor="nl-name">
            Newsletter name
          </label>
          <input
            id="nl-name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            disabled={!canEdit || pending}
          />
        </div>
        <div className="stack-sm">
          <label className="label" htmlFor="nl-sender-name">
            Sender name
          </label>
          <input
            id="nl-sender-name"
            type="text"
            value={senderName}
            onChange={(event) => setSenderName(event.target.value)}
            required
            disabled={!canEdit || pending}
          />
        </div>
        <div className="stack-sm">
          <label className="label" htmlFor="nl-reply-to">
            Reply-to email
          </label>
          <input
            id="nl-reply-to"
            type="email"
            value={replyTo}
            onChange={(event) => setReplyTo(event.target.value)}
            required
            disabled={!canEdit || pending}
          />
        </div>
        {error ? (
          <p className="note" role="alert">
            {error}
          </p>
        ) : null}
        <div className="nl-row">
          <button
            type="submit"
            className="button button-primary button-small"
            disabled={!canEdit || pending}
          >
            {pending ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : null}
            {configured ? "Save settings" : "Set up newsletter"}
          </button>
          {configured ? (
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={pending}
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}

function SendingDomainSection({
  data,
  canEdit,
  setSendingDomain,
  verifySendingDomain,
  onUpdate,
}: {
  data: CmoNewsletterState;
  canEdit: boolean;
  setSendingDomain: NewsletterActions["setSendingDomain"];
  verifySendingDomain: NewsletterActions["verifySendingDomain"];
  onUpdate: (next: CmoNewsletterState) => void;
}) {
  const { sendingDomain, fallbackAvailable } = data.sendingDomain;
  const [open, setOpen] = useState(false);
  const [fromAddress, setFromAddress] = useState(
    sendingDomain?.fromAddress ?? "",
  );
  const [pending, setPending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const statusText = sendingDomain
    ? sendingDomain.status === "VERIFIED"
      ? `Verified: sending from ${sendingDomain.fromAddress}`
      : sendingDomain.status === "FAILED"
        ? `Verification failed for ${sendingDomain.fromAddress}${sendingDomain.failureReason ? `: ${sendingDomain.failureReason}` : ""}`
        : `Pending DNS verification for ${sendingDomain.fromAddress}`
    : fallbackAvailable
      ? "Ready to send with our shared sender. Add your own address below when you want emails to come from your domain."
      : "No sending address configured yet. Add and verify your sending address before sending.";

  return (
    <section className="card stack-sm" aria-label="Sending domain">
      <div className="li">
        <span className="grow">
          <b>Sending address</b>
          <br />
          <span className="note">{statusText}</span>
        </span>
        <span className="tag">
          {sendingDomain
            ? sendingDomain.status === "VERIFIED"
              ? "Verified"
              : sendingDomain.status === "FAILED"
                ? "Needs DNS fix"
                : "Pending DNS"
            : fallbackAvailable
              ? "Shared sender"
              : "Setup needed"}
        </span>
      </div>

      {sendingDomain && sendingDomain.status !== "VERIFIED" ? (
        <div className="stack-sm">
          <p className="note">
            Add these DNS records at your domain host, then check DNS:
          </p>
          {sendingDomain.dnsRecords.map((record, index) => (
            <div className="li" key={`${record.type}-${record.name}-${index}`}>
              <span className="grow">
                <b>
                  {record.type} · {record.name}
                </b>
                <br />
                <span className="note">{record.value}</span>
              </span>
              <span className="tag">{record.status}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="nl-row">
        {canEdit && sendingDomain && sendingDomain.status !== "VERIFIED" ? (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={verifying || pending}
            onClick={async () => {
              setVerifying(true);
              setError(null);
              try {
                const res = await verifySendingDomain();
                if (res.error || !res.state) {
                  setError(res.error ?? "Could not check DNS right now.");
                  return;
                }
                onUpdate(res.state);
              } catch {
                setError("Could not check DNS right now. Try again.");
              } finally {
                setVerifying(false);
              }
            }}
          >
            {verifying ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : null}
            Check DNS
          </button>
        ) : null}
        {canEdit ? (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => {
              setFromAddress(sendingDomain?.fromAddress ?? "");
              setError(null);
              setOpen((value) => !value);
            }}
          >
            {sendingDomain ? "Change sending address" : "Use your own domain"}
          </button>
        ) : null}
      </div>

      {open && canEdit ? (
        <form
          className="stack-sm"
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            try {
              const res = await setSendingDomain(fromAddress.trim());
              if (res.error || !res.state) {
                setError(res.error ?? "Could not save sending address.");
                return;
              }
              onUpdate(res.state);
              setOpen(false);
            } catch {
              setError("Could not save sending address. Try again.");
            } finally {
              setPending(false);
            }
          }}
        >
          <label className="label" htmlFor="nl-from-address">
            From email address on your domain (for example, news@yourdomain.com)
          </label>
          <input
            id="nl-from-address"
            type="email"
            value={fromAddress}
            onChange={(event) => setFromAddress(event.target.value)}
            required
            disabled={pending}
          />
          <div className="nl-row">
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={pending}
            >
              {pending ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Save address
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function IssuesSection({
  data,
  canEdit,
  senderReady,
  actions,
  onUpdate,
}: {
  data: CmoNewsletterState;
  canEdit: boolean;
  senderReady: boolean;
  actions: NewsletterActions;
  onUpdate: (next: CmoNewsletterState) => void;
}) {
  const [composing, setComposing] = useState(false);
  const [subject, setSubject] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [body, setBody] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSubject, setEditSubject] = useState("");
  const [editPreview, setEditPreview] = useState("");
  const [editBody, setEditBody] = useState("");
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [confirmingSendId, setConfirmingSendId] = useState<string | null>(null);
  const [scheduleInput, setScheduleInput] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testSent, setTestSent] = useState<{
    issueId: string;
    sentTo: string;
  } | null>(null);

  const canSend = canEdit && senderReady && data.subscriberCounts.ACTIVE > 0;
  const senderAddress =
    data.sendingDomain.sendingDomain?.fromAddress ??
    data.newsletter?.replyTo ??
    "your verified sender";

  return (
    <section className="card stack-sm" aria-label="Newsletter issues">
      <div className="li">
        <span className="grow">
          <h3>Issues</h3>
          <span className="note">
            Write an issue, load a draft Cuso wrote, or approve and send to your
            active list.
          </span>
        </span>
        {canEdit && !composing ? (
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => {
              setError(null);
              setComposing(true);
            }}
          >
            New issue
          </button>
        ) : null}
      </div>

      {data.draftPieces.length > 0 && canEdit ? (
        <div className="stack-sm">
          <p className="label">Drafted by Cuso in your Calendar</p>
          {data.draftPieces.map((piece) => (
            <div
              className="li"
              id={"issue-piece-" + piece.entryId}
              key={piece.entryId}
            >
              <span className="grow">
                <b>{piece.title}</b>
                {piece.date ? (
                  <span className="note"> · {piece.date}</span>
                ) : null}
                <br />
                <span className="note">{piece.preview}</span>
              </span>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busyKey !== null}
                onClick={async () => {
                  setBusyKey(`draft:${piece.entryId}`);
                  setError(null);
                  try {
                    const res = await actions.createIssue({
                      subject: piece.title,
                      entryId: piece.entryId,
                    });
                    if (res.error || !res.state) {
                      setError(res.error ?? "Could not load that draft.");
                      return;
                    }
                    onUpdate(res.state);
                  } catch {
                    setError("Could not load that draft. Try again.");
                  } finally {
                    setBusyKey(null);
                  }
                }}
              >
                {busyKey === `draft:${piece.entryId}` ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : null}
                Load into issues
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {composing && canEdit ? (
        <form
          className="stack-sm"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusyKey("create");
            setError(null);
            try {
              const res = await actions.createIssue({
                subject: subject.trim(),
                previewText: previewText.trim() || null,
                body: body.trim(),
              });
              if (res.error || !res.state) {
                setError(res.error ?? "Could not save draft.");
                return;
              }
              onUpdate(res.state);
              setSubject("");
              setPreviewText("");
              setBody("");
              setComposing(false);
            } catch {
              setError("Could not save draft. Try again.");
            } finally {
              setBusyKey(null);
            }
          }}
        >
          <div className="stack-sm">
            <label className="label" htmlFor="nl-new-subject">
              Subject
            </label>
            <input
              id="nl-new-subject"
              type="text"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              required
              disabled={busyKey !== null}
            />
          </div>
          <div className="stack-sm">
            <label className="label" htmlFor="nl-new-preview">
              Preview line (optional)
            </label>
            <input
              id="nl-new-preview"
              type="text"
              value={previewText}
              onChange={(event) => setPreviewText(event.target.value)}
              disabled={busyKey !== null}
            />
          </div>
          <div className="stack-sm">
            <label className="label" htmlFor="nl-new-body">
              Message (plain text or Markdown)
            </label>
            <textarea
              id="nl-new-body"
              rows={7}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              required
              disabled={busyKey !== null}
            />
          </div>
          <div className="nl-row">
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={busyKey !== null}
            >
              {busyKey === "create" ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Save draft
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={busyKey !== null}
              onClick={() => setComposing(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}

      {data.issues.length === 0 ? (
        <p className="muted">No issues yet. Start one above.</p>
      ) : (
        <div className="stack-sm">
          {data.issues.map((issue) => {
            const editable =
              canEdit &&
              (issue.status === "DRAFT" || issue.status === "NEEDS_APPROVAL");
            const isEditing = editingId === issue.id;
            const isScheduling = schedulingId === issue.id;
            const isConfirmingSend = confirmingSendId === issue.id;
            const activeCount = data.subscriberCounts.ACTIVE;
            const recipientLabel =
              activeCount === 1
                ? "1 active subscriber"
                : `${activeCount.toLocaleString("en-US")} active subscribers`;

            return (
              <div className="stack-sm" id={"issue-" + issue.id} key={issue.id}>
                <div className="li">
                  <span className="grow">
                    <b>{issue.subject}</b>
                    <br />
                    <span className="note">
                      {issue.status === "SENT" && issue.sentAt
                        ? `Sent ${formatDateTime(issue.sentAt, data.timeZone)}`
                        : issue.status === "SCHEDULED" && issue.scheduledAt
                          ? `Scheduled for ${formatDateTime(issue.scheduledAt, issue.timezone ?? data.timeZone)}`
                          : issue.previewText ||
                            `Updated ${formatDateTime(issue.updatedAt, data.timeZone)}`}
                    </span>
                    {issue.lastError ? (
                      <>
                        <br />
                        <span className="note" role="alert">
                          {issue.lastError}
                        </span>
                      </>
                    ) : null}
                  </span>
                  <span className="tag">{issueStatusLabel(issue.status)}</span>
                </div>

                {editable && !isEditing ? (
                  <div className="nl-row">
                    <button
                      type="button"
                      className="button button-primary button-small"
                      disabled={!canSend || busyKey !== null}
                      onClick={() => {
                        setError(null);
                        setSchedulingId(null);
                        setConfirmingSendId(isConfirmingSend ? null : issue.id);
                      }}
                    >
                      Approve &amp; send
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={!canSend || busyKey !== null}
                      onClick={() => {
                        setError(null);
                        setConfirmingSendId(null);
                        setSchedulingId(isScheduling ? null : issue.id);
                      }}
                    >
                      Schedule
                    </button>
                    {actions.sendTestIssue ? (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={!senderReady || busyKey !== null}
                        onClick={async () => {
                          setBusyKey(`test:${issue.id}`);
                          setError(null);
                          setTestSent(null);
                          try {
                            const res = await actions.sendTestIssue?.(issue.id);
                            if (!res || res.error || !res.sentTo) {
                              setError(
                                res?.error ?? "Could not send a test email.",
                              );
                              return;
                            }
                            setTestSent({
                              issueId: issue.id,
                              sentTo: res.sentTo,
                            });
                          } catch {
                            setError("Could not send a test email. Try again.");
                          } finally {
                            setBusyKey(null);
                          }
                        }}
                      >
                        {busyKey === `test:${issue.id}` ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        Send test to me
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="button button-ghost button-small"
                      disabled={busyKey !== null}
                      onClick={() => {
                        setError(null);
                        setConfirmingSendId(null);
                        setSchedulingId(null);
                        setEditingId(issue.id);
                        setEditSubject(issue.subject);
                        setEditPreview(issue.previewText ?? "");
                        setEditBody(newsletterBlocksToMarkdown(issue.content));
                      }}
                    >
                      Edit
                    </button>
                  </div>
                ) : null}

                {testSent?.issueId === issue.id ? (
                  <p className="note" role="status">
                    Test email sent to {testSent.sentTo}.
                  </p>
                ) : null}

                {isConfirmingSend && canSend ? (
                  <div
                    className="stack-sm"
                    role="region"
                    aria-label={`Confirm sending ${issue.subject}`}
                  >
                    <p className="note">
                      Send &quot;{issue.subject}&quot; now to {recipientLabel}{" "}
                      from {senderAddress}? This cannot be undone.
                    </p>
                    <div className="nl-row">
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={busyKey !== null}
                        onClick={async () => {
                          setBusyKey(`send:${issue.id}`);
                          setError(null);
                          try {
                            const res = await actions.sendIssue(issue.id, {
                              revision: issue.revision,
                            });
                            if (res.error || !res.state) {
                              setError(
                                res.error ?? "Could not send this issue.",
                              );
                              return;
                            }
                            setConfirmingSendId(null);
                            onUpdate(res.state);
                          } catch {
                            setError("Could not send this issue. Try again.");
                          } finally {
                            setBusyKey(null);
                          }
                        }}
                      >
                        {busyKey === `send:${issue.id}` ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        Yes, send now
                      </button>
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busyKey !== null}
                        onClick={() => setConfirmingSendId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}

                {editable && !canSend ? (
                  <p className="note">
                    {data.subscriberCounts.ACTIVE === 0
                      ? "Add at least one active subscriber below before sending."
                      : !senderReady
                        ? "Verify your sending address above before sending."
                        : null}
                  </p>
                ) : null}

                {isScheduling && canSend ? (
                  <form
                    className="nl-row"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const when = new Date(scheduleInput);
                      if (Number.isNaN(when.getTime())) {
                        setError("Pick a valid date and time.");
                        return;
                      }
                      setBusyKey(`schedule:${issue.id}`);
                      setError(null);
                      try {
                        const res = await actions.sendIssue(issue.id, {
                          revision: issue.revision,
                          scheduledAt: when,
                          timezone: data.timeZone,
                        });
                        if (res.error || !res.state) {
                          setError(
                            res.error ?? "Could not schedule this issue.",
                          );
                          return;
                        }
                        onUpdate(res.state);
                        setSchedulingId(null);
                        setScheduleInput("");
                      } catch {
                        setError("Could not schedule this issue. Try again.");
                      } finally {
                        setBusyKey(null);
                      }
                    }}
                  >
                    <label className="label" htmlFor={`nl-sched-${issue.id}`}>
                      Send at
                    </label>
                    <input
                      id={`nl-sched-${issue.id}`}
                      type="datetime-local"
                      value={scheduleInput}
                      onChange={(event) => setScheduleInput(event.target.value)}
                      required
                      disabled={busyKey !== null}
                    />
                    <button
                      type="submit"
                      className="button button-primary button-small"
                      disabled={busyKey !== null}
                    >
                      Confirm schedule
                    </button>
                    <button
                      type="button"
                      className="button button-ghost button-small"
                      disabled={busyKey !== null}
                      onClick={() => setSchedulingId(null)}
                    >
                      Cancel
                    </button>
                  </form>
                ) : null}

                {canEdit && issue.status === "SCHEDULED" ? (
                  <div className="nl-row">
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busyKey !== null}
                      onClick={async () => {
                        setBusyKey(`cancel:${issue.id}`);
                        setError(null);
                        try {
                          const res = await actions.cancelIssue(
                            issue.id,
                            issue.revision,
                          );
                          if (res.error || !res.state) {
                            setError(res.error ?? "Could not cancel the send.");
                            return;
                          }
                          onUpdate(res.state);
                        } catch {
                          setError("Could not cancel the send. Try again.");
                        } finally {
                          setBusyKey(null);
                        }
                      }}
                    >
                      Cancel send
                    </button>
                  </div>
                ) : null}

                {isEditing ? (
                  <form
                    className="stack-sm"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      setBusyKey(`save:${issue.id}`);
                      setError(null);
                      try {
                        const res = await actions.updateIssue(issue.id, {
                          revision: issue.revision,
                          subject: editSubject.trim(),
                          previewText: editPreview.trim() || null,
                          body: editBody.trim(),
                        });
                        if (res.error || !res.state) {
                          setError(res.error ?? "Could not save edits.");
                          return;
                        }
                        onUpdate(res.state);
                        setEditingId(null);
                      } catch {
                        setError("Could not save edits. Try again.");
                      } finally {
                        setBusyKey(null);
                      }
                    }}
                  >
                    <label
                      className="label"
                      htmlFor={`nl-edit-subj-${issue.id}`}
                    >
                      Subject
                    </label>
                    <input
                      id={`nl-edit-subj-${issue.id}`}
                      type="text"
                      value={editSubject}
                      onChange={(event) => setEditSubject(event.target.value)}
                      required
                      disabled={busyKey !== null}
                    />
                    <label
                      className="label"
                      htmlFor={`nl-edit-prev-${issue.id}`}
                    >
                      Preview line
                    </label>
                    <input
                      id={`nl-edit-prev-${issue.id}`}
                      type="text"
                      value={editPreview}
                      onChange={(event) => setEditPreview(event.target.value)}
                      disabled={busyKey !== null}
                    />
                    <label
                      className="label"
                      htmlFor={`nl-edit-body-${issue.id}`}
                    >
                      Message
                    </label>
                    <textarea
                      id={`nl-edit-body-${issue.id}`}
                      rows={7}
                      value={editBody}
                      onChange={(event) => setEditBody(event.target.value)}
                      required
                      disabled={busyKey !== null}
                    />
                    <div className="nl-row">
                      <button
                        type="submit"
                        className="button button-primary button-small"
                        disabled={busyKey !== null}
                      >
                        Save changes
                      </button>
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busyKey !== null}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SubscribersSection({
  data,
  canEdit,
  actions,
  onUpdate,
}: {
  data: CmoNewsletterState;
  canEdit: boolean;
  actions: NewsletterActions;
  onUpdate: (next: CmoNewsletterState) => void;
}) {
  const [mode, setMode] = useState<"none" | "one" | "csv">("none");
  const [email, setEmail] = useState("");
  const [personName, setPersonName] = useState("");
  const [csv, setCsv] = useState("");
  const [consent, setConsent] = useState<NewsletterConsent>("ASK");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<
    CmoNewsletterImportResponse["result"] | null
  >(null);

  return (
    <section className="card stack-sm" aria-label="Newsletter subscribers">
      <div className="li">
        <span className="grow">
          <h3>Subscribers</h3>
          <span className="note">
            {data.subscriberCounts.ACTIVE.toLocaleString("en-US")} active ·{" "}
            {data.subscriberCounts.PENDING.toLocaleString("en-US")} pending
            confirmation ·{" "}
            {data.subscriberCounts.UNSUBSCRIBED.toLocaleString("en-US")}{" "}
            unsubscribed
          </span>
        </span>
        {canEdit ? (
          <div className="nl-row">
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                setError(null);
                setImportSummary(null);
                setMode(mode === "one" ? "none" : "one");
              }}
            >
              Add person
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                setError(null);
                setImportSummary(null);
                setMode(mode === "csv" ? "none" : "csv");
              }}
            >
              Import CSV
            </button>
          </div>
        ) : null}
      </div>

      {mode !== "none" && canEdit ? (
        <fieldset className="stack-sm">
          <legend className="label">Opt-in consent</legend>
          <label className="nl-row">
            <input
              type="radio"
              name="nl-consent"
              value="ASK"
              checked={consent === "ASK"}
              onChange={() => setConsent("ASK")}
              disabled={pending}
            />
            <span>Ask them to confirm first (sends a confirmation email)</span>
          </label>
          <label className="nl-row">
            <input
              type="radio"
              name="nl-consent"
              value="CONFIRMED"
              checked={consent === "CONFIRMED"}
              onChange={() => setConsent("CONFIRMED")}
              disabled={pending}
            />
            <span>They already opted in (mark active immediately)</span>
          </label>
        </fieldset>
      ) : null}

      {mode === "one" && canEdit ? (
        <form
          className="stack-sm"
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            try {
              const res = await actions.addSubscriber({
                email: email.trim(),
                name: personName.trim() || null,
                consent,
              });
              if (res.error || !res.state) {
                setError(res.error ?? "Could not add subscriber.");
                return;
              }
              onUpdate(res.state);
              setEmail("");
              setPersonName("");
              setMode("none");
            } catch {
              setError("Could not add subscriber. Try again.");
            } finally {
              setPending(false);
            }
          }}
        >
          <label className="label" htmlFor="nl-sub-email">
            Email address
          </label>
          <input
            id="nl-sub-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            disabled={pending}
          />
          <label className="label" htmlFor="nl-sub-name">
            Name (optional)
          </label>
          <input
            id="nl-sub-name"
            type="text"
            value={personName}
            onChange={(event) => setPersonName(event.target.value)}
            disabled={pending}
          />
          <div className="nl-row">
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={pending}
            >
              {pending ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Add subscriber
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={pending}
              onClick={() => setMode("none")}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {mode === "csv" && canEdit ? (
        <form
          className="stack-sm"
          onSubmit={async (event) => {
            event.preventDefault();
            const trimmed = csv.trim();
            if (!trimmed) return;
            const withHeader = /^email\b/i.test(trimmed)
              ? trimmed
              : `email\n${trimmed}`;
            setPending(true);
            setError(null);
            setImportSummary(null);
            try {
              const res = await actions.importSubscribers({
                csv: withHeader,
                consent,
              });
              if (res.error || !res.state) {
                setError(res.error ?? "Could not import CSV.");
                return;
              }
              onUpdate(res.state);
              setImportSummary(res.result);
              setCsv("");
              setMode("none");
            } catch {
              setError("Could not import CSV. Try again.");
            } finally {
              setPending(false);
            }
          }}
        >
          <label className="label" htmlFor="nl-csv">
            Paste CSV (email,name) or one email per line
          </label>
          <textarea
            id="nl-csv"
            rows={5}
            value={csv}
            onChange={(event) => setCsv(event.target.value)}
            placeholder={"email,name\nada@example.com,Ada Lovelace"}
            required
            disabled={pending}
          />
          <div className="nl-row">
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={pending}
            >
              {pending ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Import subscribers
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={pending}
              onClick={() => setMode("none")}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {importSummary ? (
        <p className="note" role="status">
          Imported {importSummary.imported} · Pending confirmation{" "}
          {importSummary.pendingConfirmation} · Already on list{" "}
          {importSummary.skippedExisting} · Skipped unsubscribed/bounced{" "}
          {importSummary.skippedUnsubscribed + importSummary.skippedBounced}
          {importSummary.invalid.length > 0
            ? ` · ${importSummary.invalid.length} invalid`
            : ""}
        </p>
      ) : null}

      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}

      {data.subscribers.length > 0 ? (
        <div className="stack-sm">
          {data.subscribers.map((subscriber) => (
            <div className="li" key={subscriber.id}>
              <span className="grow">
                <b>{subscriber.email}</b>
                {subscriber.name ? (
                  <span className="note"> · {subscriber.name}</span>
                ) : null}
              </span>
              <span className="tag">{subscriber.status.toLowerCase()}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">No subscribers yet.</p>
      )}
    </section>
  );
}
