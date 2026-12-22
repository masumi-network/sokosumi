"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { Loader2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";
import {
  channelLabel,
  connectedNetworks,
  SOCIAL_PROVIDERS,
} from "../../lib/calendar";
import { dismissedChannelSet, manualChannelSet } from "../../lib/parked";
import { type AdActions, ConnectAdsButton } from "../ads";
import { ChannelIcon } from "../channel-icon";
import {
  ChannelReview,
  type SetChannelMode,
  type SetPostingMode,
} from "../channel-review";
import { ManagedGoogle } from "../managed-google";
import type { ConnectMeasurement } from "../onboarding/plan-tabs";
import { StatusText } from "../status";
import { MeasureFunnel } from "../strategy-core";
import { ViewLink } from "./view-link";

interface PageProps {
  overview: CmoOverview;
  compose: (text: string) => void;
}

type Provider = (typeof SOCIAL_PROVIDERS)[number];

/** Starts a network's connection; the provider sends the founder back to CMO. */
export type ConnectChannel = (
  provider: Provider,
) => Promise<{ url: string | null; error: string | null }>;

/** Disconnects a connected social account and returns the refreshed overview. */
export type DisconnectChannel = (
  socialConnectionId: string,
) => Promise<{ overview: CmoOverview | null; error: string | null }>;

/** Who posts while no account is connected: the owner by hand, or nobody yet. */
function PostingModeCard({
  overview,
  setPostingMode,
  onChange,
}: {
  overview: CmoOverview;
  setPostingMode: SetPostingMode;
  onChange: (overview: CmoOverview) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const self = overview.postingMode === "self";
  return (
    <section className="card" aria-labelledby="who-posts">
      <div className="li">
        <span className="grow">
          <b id="who-posts">Who posts</b>
          <br />
          <span className="note">
            {self
              ? "You post by hand from Today. Connect an account below and Cuso posts for you."
              : "Cuso posts once you connect an account below. Until then you can post them yourself."}
          </span>
        </span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const result = await setPostingMode(self ? "cuso" : "self");
              if (result.overview) onChange(result.overview);
              else setError(result.error ?? "Could not save. Try again.");
            } catch {
              setError("Could not save. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          {self ? "Stop posting by hand" : "Post them myself"}
        </button>
      </div>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** Networks where one sign-in reaches several accounts, so the pick can change. */
const PICKED_ACCOUNT: ReadonlySet<Provider> = new Set(["linkedin", "facebook"]);

export function ChannelsPage({
  overview,
  connect,
  connectAds,
  managedGoogleAds,
  onChange,
  connectError = null,
  connectNotice = null,
  adsError = null,
  change,
  disconnect,
  setChannelMode,
  setPostingMode,
  openSeo,
  openNewsletter,
  connectMeasurement,
  measureError = null,
}: PageProps & {
  connect: ConnectChannel;
  onChange: (overview: CmoOverview) => void;
  connectAds: AdActions["connectAds"];
  managedGoogleAds?: AdActions["managedGoogleAds"];
  /** Why the connection that sent the founder back did not finish. */
  connectError?: string | null;
  /** The connection that sent the founder back finished. */
  connectNotice?: string | null;
  /** Why the ad-account connection that sent the founder back did not finish. */
  adsError?: string | null;
  /** Signs in again to put another account in a connection's place. */
  change?: (socialConnectionId: string) => ReturnType<ConnectChannel>;
  /** Disconnects a connected social account from this Cuso's Project. */
  disconnect?: DisconnectChannel;
  /** Updates how an unconnected social channel produces posts. */
  setChannelMode?: SetChannelMode;
  /** Who posts while nothing is connected: Cuso waits, or the owner posts by hand. */
  setPostingMode?: SetPostingMode;
  /** Opens the SEO tab, where search work and Search Console live. */
  openSeo: () => void;
  /** Opens the Newsletter tab, where list, sender and issues live. */
  openNewsletter: () => void;
  connectMeasurement: ConnectMeasurement;
  /** Why the measurement connection that sent the founder back did not finish. */
  measureError?: string | null;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Provider | null>(null);
  const [confirming, setConfirming] = useState<Provider | null>(null);
  const [disconnecting, setDisconnecting] = useState<Provider | null>(null);
  const [updatingMode, setUpdatingMode] = useState<Provider | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(connectNotice);
  const [error, setError] = useState<string | null>(adsError ?? connectError);
  const [, startTransition] = useTransition();
  const disconnectInFlightRef = useRef(false);
  const disconnectButtonsRef = useRef<
    Partial<Record<Provider, HTMLButtonElement | null>>
  >({});
  const focusAfterDisconnectRef = useRef<Provider | null>(null);
  const connected = connectedNetworks(overview.channels);
  const dismissed = dismissedChannelSet(overview);
  const manual = manualChannelSet(overview);
  const busy =
    saving !== null ||
    pending !== null ||
    disconnecting !== null ||
    updatingMode !== null;

  async function restoreChannel(provider: Provider) {
    if (!setChannelMode || busy) return;
    setUpdatingMode(provider);
    setError(null);
    setNotice(null);
    try {
      const result = await setChannelMode(provider, "parked");
      if (result.error || !result.overview) {
        setError(result.error ?? "Could not update this channel. Try again.");
        return;
      }
      setNotice(`Showing ${channelLabel(provider)} placeholders again.`);
      onChange(result.overview);
    } catch {
      setError("Could not update this channel. Try again.");
    } finally {
      setUpdatingMode(null);
    }
  }

  function start(provider: Provider, replaceId?: string) {
    setConfirming(null);
    setDisconnectError(null);
    setNotice(null);
    setPending(provider);
    setError(null);
    startTransition(async () => {
      const result = await (replaceId && change
        ? change(replaceId)
        : connect(provider)
      ).catch(() => ({
        url: null,
        error: "Could not start connecting. Try again.",
      }));
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      setPending(null);
      setError(
        result.error && /configured|unavailable|set up/i.test(result.error)
          ? "Connecting accounts isn't available here yet."
          : (result.error ?? "Could not start connecting. Try again."),
      );
    });
  }

  function toggleConfirm(provider: Provider) {
    if (busy) return;
    setDisconnectError(null);
    setNotice(null);
    setConfirming((current) => (current === provider ? null : provider));
  }

  function cancelConfirm(provider: Provider) {
    if (disconnecting) return;
    setConfirming(null);
    setDisconnectError(null);
    disconnectButtonsRef.current[provider]?.focus();
  }

  async function confirmDisconnect(provider: Provider, connectionId: string) {
    if (!disconnect || disconnectInFlightRef.current) return;
    disconnectInFlightRef.current = true;
    setDisconnecting(provider);
    setDisconnectError(null);
    setNotice(null);
    try {
      const result = await disconnect(connectionId);
      if (result.error || !result.overview) {
        setDisconnectError(
          result.error ?? "Could not disconnect the account. Try again.",
        );
        return;
      }
      focusAfterDisconnectRef.current = provider;
      setConfirming(null);
      setNotice(`Disconnected ${channelLabel(provider)}.`);
      onChange(result.overview);
    } catch {
      setDisconnectError("Could not disconnect the account. Try again.");
    } finally {
      disconnectInFlightRef.current = false;
      setDisconnecting(null);
    }
  }

  const available = SOCIAL_PROVIDERS.filter(
    // TikTok only where Core can connect it (it holds a Zernio key).
    (provider) =>
      provider !== "tiktok" ||
      overview.tiktokEnabled ||
      connected.includes(provider),
  );
  function accounts(connectedGroup: boolean) {
    const providers = available.filter(
      (provider) => connected.includes(provider) === connectedGroup,
    );
    if (!providers.length) return null;
    return (
      <section className="social-group">
        <h3>{connectedGroup ? "Connected channels" : "Add a channel"}</h3>
        <ul className="list">
          {providers.map((provider) => {
            const label = channelLabel(provider);
            const account = overview.channels.find(
              (channel) => channel.provider.toLowerCase() === provider,
            );
            const status = account?.status.toUpperCase();
            const active = status === "ACTIVE";
            const disconnected = !account || status === "DISCONNECTED";
            const needsReconnect = Boolean(account && !active && !disconnected);
            const accountName = account
              ? (account.handle ?? account.displayName)
              : null;
            const isConfirming =
              active &&
              Boolean(account) &&
              Boolean(disconnect) &&
              confirming === provider;
            const review = (
              <ChannelReview
                provider={provider}
                overview={overview}
                busy={busy}
                save={
                  setChannelMode
                    ? async (mode) => {
                        setSaving(provider);
                        setReviewNotice(null);
                        try {
                          const result = await setChannelMode(provider, mode);
                          if (result.overview) {
                            onChange(result.overview);
                            setReviewNotice(
                              `Saved for ${channelLabel(provider)}.`,
                            );
                          } else
                            setReviewNotice(
                              result.error ??
                                "Could not save your choice. Try again.",
                            );
                        } catch {
                          setReviewNotice(
                            "Could not save your choice. Try again.",
                          );
                        } finally {
                          setSaving(null);
                        }
                      }
                    : undefined
                }
              />
            );
            return (
              <li
                key={provider}
                className="crow"
                onKeyDown={(event) => {
                  if (
                    isConfirming &&
                    event.key === "Escape" &&
                    !disconnecting
                  ) {
                    event.preventDefault();
                    cancelConfirm(provider);
                  }
                }}
              >
                <ChannelIcon channel={provider} size={20} />
                <span className="grow">
                  <b>{label}</b>
                  <br />
                  <span className="note">
                    {disconnected
                      ? dismissed.has(provider)
                        ? "Turned off"
                        : manual.has(provider)
                          ? "Not connected · manual drafts"
                          : "Not connected"
                      : `${accountName ?? "Connected"}${account.personalProfile ? " · your personal profile" : ""}`}
                    {provider === "tiktok" && !active
                      ? ". You confirm each video before it goes out."
                      : null}
                  </span>
                </span>
                {active ? review : null}
                {active ? (
                  <span className="crow-actions">
                    <StatusText>Connected</StatusText>
                    {account && change && PICKED_ACCOUNT.has(provider) ? (
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busy}
                        onClick={() => start(provider, account.id)}
                      >
                        {pending === provider ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        Change
                      </button>
                    ) : null}
                    {account && disconnect ? (
                      <button
                        ref={(node) => {
                          disconnectButtonsRef.current[provider] = node;
                        }}
                        type="button"
                        className="button button-ghost button-small"
                        aria-label={`Disconnect ${label}`}
                        aria-expanded={isConfirming}
                        disabled={busy}
                        onClick={() => toggleConfirm(provider)}
                      >
                        Disconnect
                      </button>
                    ) : null}
                  </span>
                ) : (
                  <span className="crow-actions">
                    {dismissed.has(provider) && setChannelMode ? (
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busy}
                        onClick={() => void restoreChannel(provider)}
                      >
                        {updatingMode === provider
                          ? "Restoring…"
                          : "Show again"}
                      </button>
                    ) : null}
                    <button
                      ref={(node) => {
                        if (
                          node &&
                          focusAfterDisconnectRef.current === provider
                        ) {
                          focusAfterDisconnectRef.current = null;
                          node.focus();
                        }
                      }}
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => start(provider)}
                    >
                      {pending === provider ? (
                        <Loader2
                          size={14}
                          className="spin"
                          aria-hidden="true"
                        />
                      ) : null}
                      {needsReconnect ? "Reconnect" : "Connect"}
                    </button>
                  </span>
                )}
                {!active && provider !== "tiktok" ? (
                  <details className="preconnect">
                    <summary>Posting permissions</summary>
                    {review}
                  </details>
                ) : null}
                {isConfirming && account ? (
                  <div
                    className="crow-confirm"
                    role="region"
                    aria-label={`Disconnect ${label}`}
                  >
                    <p className="note">
                      Disconnect {label}
                      {accountName ? ` (${accountName})` : ""}? Scheduled posts
                      on {label} will not go out until you connect an account
                      again.
                    </p>
                    {disconnectError ? (
                      <p className="note" role="alert">
                        {disconnectError}
                      </p>
                    ) : null}
                    <div className="crow-confirm-actions">
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => confirmDisconnect(provider, account.id)}
                      >
                        {disconnecting === provider ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        {disconnecting === provider
                          ? "Disconnecting…"
                          : "Yes, disconnect"}
                      </button>
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busy}
                        onClick={() => cancelConfirm(provider)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    );
  }
  return (
    <div className="page-body">
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      {saving || reviewNotice ? (
        <p className="note" role="status">
          {saving ? "Saving…" : reviewNotice}
        </p>
      ) : null}
      {notice ? (
        <p className="note" role="status">
          {notice}
        </p>
      ) : null}
      {setPostingMode && connected.length === 0 ? (
        <PostingModeCard
          overview={overview}
          setPostingMode={setPostingMode}
          onChange={onChange}
        />
      ) : null}
      {accounts(true)}
      {accounts(false)}
      <p className="note">
        Posting permissions apply to strategy posts, including scheduled posts.
        Switching to auto-publish leaves waiting drafts for you to approve.
      </p>
      <ManagedGoogle overview={overview} managedGoogleAds={managedGoogleAds} />
      {META_ADS_OFFERED || overview.adProviders.includes("meta_ads") ? (
        <section className="card">
          <h3>Meta ads</h3>
          <p className="muted">
            {AGENT_NAME} writes the ads. You launch each one and pay Meta
            directly.
          </p>
          <div className="crow">
            <ChannelIcon channel="meta_ads" size={20} />
            <span className="grow">
              <b>Facebook and Instagram</b>
            </span>
            {overview.adProviders.includes("meta_ads") ? (
              <StatusText>Connected</StatusText>
            ) : (
              <ConnectAdsButton
                provider="meta_ads"
                from="app"
                connectAds={connectAds}
              />
            )}
          </div>
        </section>
      ) : null}
      <section className="card">
        <h3>Newsletter</h3>
        <MailingList
          size={overview.mailingListSize}
          openNewsletter={openNewsletter}
        />
      </section>
      <section className="card">
        <h3>Your numbers</h3>
        <p className="muted">
          Connect these and {AGENT_NAME} reads real searches, visits and orders
          instead of estimating them.
        </p>
        <MeasureFunnel
          sources={overview.measurement}
          onConnect={connectMeasurement}
          measureError={measureError}
          connectedLinks={{
            google_search_console: (
              <ViewLink view="seo" open={openSeo} className="ob-link">
                Open SEO
              </ViewLink>
            ),
          }}
        />
      </section>
      <p className="note">
        {AGENT_NAME} plans for every channel he can reach, and never posts
        outside the strategy you approved.
      </p>
    </div>
  );
}

interface MailingListProps {
  size: number;
  openNewsletter: () => void;
}

/** The addresses Cuso writes the newsletter for; the owner sends each issue from CMO. */
function MailingList({ size, openNewsletter }: MailingListProps) {
  const count = new Intl.NumberFormat("en-GB").format(size);
  return (
    <>
      <p className="muted">
        {AGENT_NAME} writes each issue for the people on your list. Approve and
        send directly from Newsletter.
      </p>
      <div className="li">
        <span className="grow">
          <b>Send from here</b>
          <br />
          <span className="note">
            Set up your sender, manage subscribers, and approve and send issues
            in one place.
          </span>
        </span>
        <ViewLink
          view="newsletter"
          open={openNewsletter}
          className="button button-secondary button-small"
        >
          Open Newsletter
        </ViewLink>
      </div>
      <div className="li">
        <span className="grow">
          {size > 0 ? (
            <StatusText>
              <span className="num">{count}</span> addresses
            </StatusText>
          ) : (
            <span className="muted">No list yet</span>
          )}
        </span>
      </div>
    </>
  );
}
