"use client";

import "./strategy-page.css";

import type { CmoOverview } from "@sokosumi/core-client";
import { ArrowRight, CalendarDays } from "lucide-react";
import { useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { formatDay } from "../../lib/calendar";
import { PlanReview } from "../onboarding/plan-step";
import {
  ShareStrategyButton,
  type ShareStrategyResult,
} from "../share-strategy-button";
import { StatusText } from "../status";
import { WriteNewStrategy } from "./write-new-strategy";

interface StrategyVersionsProps {
  overview: CmoOverview;
  onApprove?: (versionId: string) => Promise<void>;
}

/**
 * Every version of the strategy, newest first. The approved one is what
 * Cuso carries out; owners and admins go back to an earlier one by
 * approving it again.
 */
export function StrategyVersions({
  overview,
  onApprove,
}: StrategyVersionsProps) {
  const [pending, startTransition] = useTransition();
  const versions = overview.strategyVersions;
  if (versions.length < 2) return null;
  return (
    <section className="card plan-week" aria-label="Versions">
      <p className="plan-week-head">
        <b>Versions</b>
      </p>
      <ul className="plan-items">
        {versions.map((version, index) => (
          <li key={version.id} className="plan-item">
            <span className="plan-day num">
              {formatDay(version.createdAt.toISOString().slice(0, 10), {
                day: "numeric",
                month: "short",
              })}
            </span>
            <span className="plan-item-title">
              {index === 0 ? "Newest" : `Version ${versions.length - index}`}
            </span>
            {version.approvedAt ? (
              <StatusText>Approved</StatusText>
            ) : overview.viewerCanApprove &&
              onApprove &&
              !(index === 0 && overview.strategyShort) ? (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={pending}
                onClick={() => startTransition(() => onApprove(version.id))}
              >
                {index === 0
                  ? "Approve this version"
                  : "Go back to this version"}
              </button>
            ) : (
              <span className="muted">Draft</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface StrategyPageProps {
  overview: CmoOverview;
  onOpenCalendar: () => void;
  /** Opens Chat prefilled to convene the marketing council on this strategy. */
  onAskCouncil?: () => void;
  /** The owner's Yes or No to ads; returns why it did not go through. */
  onSetAds: (monthly: number, currency: string) => Promise<string | null>;
  /** Approves an earlier version again: Cuso goes back to that plan. */
  onApprove?: (versionId: string) => Promise<void>;
  /** Asks for a whole new strategy; returns why it could not start. */
  onWriteNew?: () => Promise<string | null>;
  /** Mints a public link so the founder can share this strategy with teammates. */
  onShare?: () => Promise<ShareStrategyResult>;
}

/**
 * The plan as the hiring review shows it, read-only: the goal, what was
 * checked and the tabs. The pieces themselves live on the Calendar page.
 */
export function StrategyPage({
  overview,
  onOpenCalendar,
  onAskCouncil,
  onSetAds,
  onApprove,
  onWriteNew,
  onShare,
}: StrategyPageProps) {
  const strategy = overview.strategy;
  if (!strategy) {
    return (
      <div className="empty">
        <span className="shape" aria-hidden="true" />
        <span>{AGENT_NAME} is still writing the strategy.</span>
      </div>
    );
  }
  return (
    <div className="plan">
      <PlanReview
        overview={overview}
        readOnly
        onRequest={async () => null}
        onSetAds={onSetAds}
        onAnswer={async () => {}}
        onUpdate={async () => null}
        onApprove={async () => {}}
      />
      <div className="panel">
        <button
          type="button"
          className="button button-secondary"
          onClick={onOpenCalendar}
        >
          <CalendarDays size={15} aria-hidden="true" />
          See your month in the calendar
          <ArrowRight size={15} aria-hidden="true" />
        </button>
        {onShare ? <ShareStrategyButton onShare={onShare} /> : null}
        <StrategyVersions overview={overview} onApprove={onApprove} />
        {onAskCouncil ? (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={onAskCouncil}
          >
            Ask the marketing council
          </button>
        ) : null}
        {onWriteNew ? (
          <WriteNewStrategy overview={overview} onWriteNew={onWriteNew} />
        ) : null}
      </div>
    </div>
  );
}
