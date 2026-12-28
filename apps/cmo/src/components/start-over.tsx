"use client";

import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { AGENT_NAME } from "../lib/agent";
import { SubmitButton } from "./submit-button";

interface StartOverProps {
  /** Archives this Cuso and opens the hiring form; a refusal comes back as text. */
  startOver: () => Promise<string | null>;
  /** This Cuso has a subscription: starting over ends it and his credits. */
  subscribed: boolean;
  className: string;
  label?: string;
}

/**
 * Hire Cuso again for another website. Asks once, since it stops this Cuso's
 * work and cancels his unsent posts.
 */
export function StartOver({
  startOver,
  subscribed,
  className,
  label = "Start over",
}: StartOverProps) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!asking) {
    return (
      <button
        type="button"
        className={className}
        onClick={() => setAsking(true)}
      >
        <RotateCcw size={14} aria-hidden="true" />
        {label}
      </button>
    );
  }
  return (
    <form
      className="start-over"
      action={async () => setError(await startOver())}
    >
      <p className="note">
        {AGENT_NAME} stops and his unsent posts are canceled. Your chat and
        files are kept.
      </p>
      {subscribed ? (
        <p className="note">
          His subscription ends now without a refund, and his credits are
          removed.
        </p>
      ) : null}
      <div className="start-over-actions">
        <SubmitButton className={className}>Start over</SubmitButton>
        <button
          type="button"
          className="button button-ghost button-small"
          onClick={() => setAsking(false)}
        >
          Cancel
        </button>
      </div>
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

interface AdminRestartProps {
  /** Restarts Cuso's onboarding from scratch in place; a refusal comes back as text. */
  adminRestart: () => Promise<string | null>;
  className: string;
}

/**
 * Platform admin in-place restart: clears Brand Brain, strategy, and unsent
 * posts while keeping the subscription, credits, connected accounts, and
 * published posts.
 */
export function AdminRestart({ adminRestart, className }: AdminRestartProps) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!asking) {
    return (
      <button
        type="button"
        className={className}
        onClick={() => setAsking(true)}
      >
        <RotateCcw size={14} aria-hidden="true" />
        Restart from scratch (Admin)
      </button>
    );
  }
  return (
    <form
      className="start-over"
      action={async () => setError(await adminRestart())}
    >
      <p className="note">
        Clears Brand Brain, strategy, and unsent posts, then restarts onboarding
        from scratch. Keeps the subscription, credits, connected accounts, and
        published posts.
      </p>
      <div className="start-over-actions">
        <SubmitButton className={className}>Restart from scratch</SubmitButton>
        <button
          type="button"
          className="button button-ghost button-small"
          onClick={() => setAsking(false)}
        >
          Cancel
        </button>
      </div>
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
