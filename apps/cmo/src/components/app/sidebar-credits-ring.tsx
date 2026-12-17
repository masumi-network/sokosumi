"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useId, useRef, useState } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { usePopupPresence } from "../../hooks/effects/use-popup-presence";
import type { View } from "../../lib/views";
import { StatusDisc } from "../status";
import { type StartTopUp, TopUpButton } from "../top-up";
import { creditSummary, formatCredits } from "./credits-card";
import { ViewLink } from "./view-link";

/** SVG ring geometry (32x32 viewBox, rendered at 30x30). */
export const RING_RADIUS = 12;
export const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Stroke dashoffset for the remaining-credits arc, or null when empty so no
 * stray round-cap dot renders at 12 o'clock.
 */
export function creditsArcOffset(remainingRatio: number): number | null {
  if (remainingRatio <= 0) return null;
  const visibleRatio = Math.min(1, Math.max(0.04, remainingRatio));
  return RING_CIRCUMFERENCE * (1 - visibleRatio);
}

interface SidebarCreditsRingProps {
  billing: CmoOverview["billing"];
  topUp?: StartTopUp | null;
  onOpenSettings: (view: View) => void;
}

/**
 * Compact circular credits indicator for the CMO sidebar footer.
 * Displays the remaining credit share as a rounded-cap SVG ring around a
 * centered rounded diamond, and opens a top-layer popover with spend breakdown
 * and billing actions on click.
 */
export function SidebarCreditsRing({
  billing,
  topUp = null,
  onOpenSettings,
}: SidebarCreditsRingProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const popoverId = `credits-ring-pop-${id.replace(/\W/g, "")}`;
  const anchor = `--credits-ring-${id.replace(/\W/g, "")}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const present = usePopupPresence(open, popoverRef);
  const summary = creditSummary(billing);
  const arcOffset = creditsArcOffset(summary.remainingRatio);

  const label =
    summary.allowance !== null && summary.available <= summary.allowance
      ? `Credits: ${summary.available.toLocaleString("en")} of ${summary.allowance.toLocaleString("en")} left (${summary.remainingPercent}%)`
      : summary.allowance !== null
        ? `Credits: ${summary.available.toLocaleString("en")} left (${summary.allowance.toLocaleString("en")}/mo plan)`
        : `Credits: ${summary.available.toLocaleString("en")} left`;

  const supportsNativePopover = () =>
    typeof popoverRef.current?.showPopover === "function" &&
    typeof popoverRef.current?.hidePopover === "function";

  const close = (focusTrigger: boolean) => {
    const element = popoverRef.current;
    if (supportsNativePopover() && element?.matches(":popover-open")) {
      element.hidePopover();
    }
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  };

  useEventListener(open ? "document" : null, "pointerdown", (event) => {
    if (supportsNativePopover()) return;
    if (rootRef.current?.contains(event.target as Node)) return;
    close(false);
  });

  useEventListener(open ? "document" : null, "keydown", (event) => {
    if (event.key !== "Escape") return;
    if (supportsNativePopover()) return;
    event.preventDefault();
    close(true);
  });

  const showBar =
    summary.allowance !== null || summary.used > 0 || summary.available <= 0;

  return (
    <div className="credits-ring-wrap" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="credits-ring-trigger"
        data-level={summary.level}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={popoverId}
        popoverTarget={popoverId}
        style={{ anchorName: anchor }}
        onClick={() => {
          if (!supportsNativePopover()) {
            setOpen((value) => !value);
          }
        }}
      >
        <svg
          className="credits-ring-svg"
          width={30}
          height={30}
          viewBox="0 0 32 32"
          aria-hidden="true"
          focusable="false"
        >
          <circle
            className="credits-ring-track"
            cx={16}
            cy={16}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={2.5}
          />
          {arcOffset !== null ? (
            <circle
              className="credits-ring-arc"
              cx={16}
              cy={16}
              r={RING_RADIUS}
              fill="none"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={arcOffset}
              transform="rotate(-90 16 16)"
            />
          ) : null}
          <rect
            className="credits-ring-diamond"
            x={12.5}
            y={12.5}
            width={7}
            height={7}
            rx={1.5}
            transform="rotate(45 16 16)"
          />
        </svg>
      </button>
      <div
        id={popoverId}
        ref={popoverRef}
        popover="auto"
        className="credits-pop"
        data-level={summary.level}
        data-open={open ? "" : undefined}
        style={{ positionAnchor: anchor }}
        aria-label="Credits"
        onToggle={(event) => {
          setOpen(event.newState === "open");
        }}
      >
        {present ? (
          <>
            <div className="credits-pop-head">
              <div className="credits-pop-title-row">
                {summary.level !== "normal" ? (
                  <StatusDisc
                    status={summary.level === "empty" ? "fail" : "warn"}
                    decorative
                  />
                ) : null}
                <p className="credits-pop-headline">
                  <span className="num">
                    {summary.available.toLocaleString("en")}
                  </span>{" "}
                  credits left
                </p>
                {summary.allowance !== null &&
                summary.available <= summary.allowance ? (
                  <span className="credits-pop-pct num">
                    {summary.remainingPercent}%
                  </span>
                ) : null}
              </div>
              <p className="credits-pop-sub">
                {summary.allowance !== null ? (
                  summary.used > summary.allowance ? (
                    <>
                      <span className="num">{formatCredits(summary.used)}</span>{" "}
                      used this month ({summary.allowance.toLocaleString("en")}
                      /mo plan)
                      {summary.renews ? <> · Renews {summary.renews}</> : null}
                    </>
                  ) : (
                    <>
                      <span className="num">{formatCredits(summary.used)}</span>{" "}
                      of{" "}
                      <span className="num">
                        {summary.allowance.toLocaleString("en")}
                      </span>{" "}
                      used this month
                      {summary.renews ? <> · Renews {summary.renews}</> : null}
                    </>
                  )
                ) : summary.used > 0 ? (
                  <>
                    <span className="num">{formatCredits(summary.used)}</span>{" "}
                    credits used in the last 30 days
                  </>
                ) : (
                  "No credits used in the last 30 days."
                )}
              </p>
              {showBar ? (
                <span
                  className="uprogress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={summary.remainingPercent}
                  aria-label="Credits remaining"
                >
                  <span style={{ width: `${summary.remainingPercent}%` }} />
                </span>
              ) : null}
            </div>
            {summary.rows.length > 0 ? (
              <ul className="credits-pop-breakdown">
                {summary.rows.map((row) => (
                  <li key={row.key} className="credits-pop-row">
                    <span className="credits-pop-row-label">
                      {row.label}
                      {row.detail ? (
                        <span className="credits-pop-row-detail">
                          {" "}
                          · {row.detail}
                        </span>
                      ) : null}
                    </span>
                    <span className="credits-pop-row-value num">
                      {formatCredits(row.credits)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="credits-pop-actions">
              {topUp ? (
                <TopUpButton
                  startTopUp={topUp}
                  className="button button-small"
                  label="Add credits"
                />
              ) : null}
              <ViewLink
                view="settings"
                open={(next) => {
                  close(false);
                  onOpenSettings(next);
                }}
                className="credits-pop-settings"
              >
                Billing &amp; Settings
              </ViewLink>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
