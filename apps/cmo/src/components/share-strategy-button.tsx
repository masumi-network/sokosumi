"use client";

import "./share/shared-strategy.css";

import { Check, Loader2, Share2 } from "lucide-react";
import { useState } from "react";
import { useTimeout } from "../hooks/effects/use-timeout";

export type ShareStrategyResult = {
  shareUrl: string | null;
  error: string | null;
};

interface ShareStrategyButtonProps {
  onShare: () => Promise<ShareStrategyResult>;
  disabled?: boolean;
  small?: boolean;
}

/**
 * Copies a public, read-only link to the strategy so a founder can share it
 * with teammates without asking them to sign in.
 */
export function ShareStrategyButton({
  onShare,
  disabled = false,
  small = false,
}: ShareStrategyButtonProps) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useTimeout(() => setCopied(false), copied ? 3_000 : null);

  async function handleShare() {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    setFallbackUrl(null);
    try {
      const result = await onShare();
      if (result.error || !result.shareUrl) {
        setError(
          result.error ?? "Could not create a share link right now. Try again.",
        );
        return;
      }
      try {
        await navigator.clipboard.writeText(result.shareUrl);
        setCopied(true);
      } catch {
        setFallbackUrl(result.shareUrl);
      }
    } catch {
      setError("Could not create a share link right now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="share-strategy-wrap">
      <button
        type="button"
        className={`button button-secondary${small ? " button-small" : ""}`}
        disabled={disabled || busy}
        onClick={() => void handleShare()}
      >
        {busy ? (
          <Loader2 size={15} className="spin" aria-hidden="true" />
        ) : copied ? (
          <Check size={15} aria-hidden="true" />
        ) : (
          <Share2 size={15} aria-hidden="true" />
        )}
        {busy ? "Creating link…" : copied ? "Link copied" : "Share strategy"}
      </button>
      {fallbackUrl ? (
        <span className="note share-strategy-note" role="status">
          Share link:{" "}
          <a href={fallbackUrl} target="_blank" rel="noopener noreferrer">
            {fallbackUrl}
          </a>
        </span>
      ) : null}
      {error ? (
        <span className="note share-strategy-note" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
