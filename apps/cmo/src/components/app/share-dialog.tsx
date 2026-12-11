"use client";

import { Check, Copy, Gift, Mail, X } from "lucide-react";
import { useState } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { AGENT_NAME } from "../../lib/agent";
import { CusoVideo } from "../cuso-video";

export interface ReferralInfo {
  referralCode: string;
  shareUrl: string;
  referralsCount: number;
  rewardedCount: number;
}

export type LoadReferral = () => Promise<{
  referral: ReferralInfo | null;
  error: string | null;
}>;

interface ShareDialogProps {
  referral: ReferralInfo | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
}

/**
 * In-app referral dialog: gives the owner their personal pricing link where
 * recipients immediately see 1 month free, and tracks free months earned.
 */
export function ShareDialog({
  referral,
  loading,
  error,
  onRetry,
  onClose,
}: ShareDialogProps) {
  const [copied, setCopied] = useState(false);

  useEventListener("window", "keydown", (event) => {
    if (event.key === "Escape") onClose();
  });

  async function copyLink() {
    if (!referral?.shareUrl) return;
    try {
      await navigator.clipboard.writeText(referral.shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      // Clipboard may be unavailable in restricted contexts; field remains selectable.
    }
  }

  const shareText = referral
    ? `I'm using ${AGENT_NAME} as my AI CMO. Use my link to get your first month free:`
    : "";
  const xIntentUrl = referral
    ? `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(referral.shareUrl)}`
    : null;
  const mailtoUrl = referral
    ? `mailto:?subject=${encodeURIComponent("Get 1 month free on CMO.XYZ")}&body=${encodeURIComponent(`${shareText}\n\n${referral.shareUrl}`)}`
    : null;

  return (
    <>
      <div className="sheet-scrim" aria-hidden="true" onClick={onClose} />
      <div
        className="share-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-dialog-title"
      >
        <div className="share-dialog-head">
          <span className="share-dialog-pill">
            <Gift size={14} aria-hidden="true" />
            Give 1 month, get 1 month
          </span>
          <button
            type="button"
            className="ob-side-close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="share-dialog-lead">
          <CusoVideo
            clip="idle"
            fallback="friendly"
            alt={`${AGENT_NAME} waving`}
            size={96}
          />
          <h2 id="share-dialog-title">
            Share {AGENT_NAME}, both get a month free
          </h2>
          <p className="muted">
            Your friend sees 1 month free right on the pricing page. When they
            subscribe to a paid plan, your next month is free too.
          </p>
        </div>

        {loading ? (
          <p className="muted share-dialog-status" role="status">
            Loading your share link…
          </p>
        ) : error ? (
          <div className="share-dialog-error">
            <p className="alert" role="alert">
              {error}
            </p>
            <button
              type="button"
              className="button button-small"
              onClick={onRetry}
            >
              Try again
            </button>
          </div>
        ) : referral ? (
          <>
            <div className="share-dialog-link-row">
              <label className="ob-sr" htmlFor="share-referral-url">
                Your share link
              </label>
              <input
                id="share-referral-url"
                type="text"
                readOnly
                value={referral.shareUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
              <button
                type="button"
                className="button"
                autoFocus
                onClick={() => void copyLink()}
              >
                {copied ? (
                  <>
                    <Check size={16} aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy size={16} aria-hidden="true" />
                    Copy link
                  </>
                )}
              </button>
            </div>

            <div className="share-dialog-actions">
              {xIntentUrl ? (
                <a
                  className="button button-secondary button-small"
                  href={xIntentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Share on X
                </a>
              ) : null}
              {mailtoUrl ? (
                <a
                  className="button button-secondary button-small"
                  href={mailtoUrl}
                >
                  <Mail size={14} aria-hidden="true" />
                  Email link
                </a>
              ) : null}
            </div>

            <dl className="share-dialog-stats">
              <div>
                <dt>Friends signed up</dt>
                <dd className="num">{referral.referralsCount}</dd>
              </div>
              <div>
                <dt>Free months earned</dt>
                <dd className="num">{referral.rewardedCount}</dd>
              </div>
            </dl>
          </>
        ) : null}
      </div>
    </>
  );
}
