"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Check, RotateCw } from "lucide-react";
import { useId, useRef } from "react";
import { AGENT_NAME } from "../lib/agent";

type Target = "copy" | "visual" | "both";

/** What Alexa, our human CMO, did with a post: approved it, or sent it back. */
export type AlexaReview =
  | { kind: "approved"; reviewerName: string; edited?: boolean }
  | { kind: "requested"; reviewerName: string; target: Target };

/** The picture or video a post carries, as an owner names it. */
export type AlexaVisual = "picture" | "video";

export function alexaVisualOf(
  media: { kind: "image" | "video" } | undefined,
): AlexaVisual | null {
  if (!media) return null;
  return media.kind === "video" ? "video" : "picture";
}

/** Alexa's review of a calendar piece, read under its post's id or its own. */
export function alexaReviewOf(
  overview:
    | Pick<CmoOverview, "humanApprovals" | "humanReviewRequests">
    | undefined,
  entry: { id: string; socialPostId?: string | null },
): AlexaReview | null {
  const ids = [entry.socialPostId ?? entry.id, entry.id];
  for (const id of ids) {
    const approval = overview?.humanApprovals?.[id];
    if (approval) {
      return {
        kind: "approved",
        reviewerName: approval.reviewerName,
        edited: approval.edited,
      };
    }
    const request = overview?.humanReviewRequests?.[id];
    if (request) {
      return {
        kind: "requested",
        reviewerName: request.reviewerName,
        target: request.target,
      };
    }
  }
  return null;
}

function asked(target: Target, visual: AlexaVisual): string {
  if (target === "copy") return "new words";
  if (target === "visual") return `a new ${visual}`;
  return `new words and a new ${visual}`;
}

const REMAKING: Record<Target, string> = {
  copy: "writing them",
  visual: "making it",
  both: "making them",
};

/** The badge's own words: what Alexa did, in a few words. */
export function alexaLabel(
  review: AlexaReview,
  visual: AlexaVisual = "picture",
): string {
  if (review.kind === "approved") {
    return `${review.reviewerName}-Approved · ${review.edited ? "Edited" : "Reviewed"} by our human CMO`;
  }
  return `${review.reviewerName} asked for ${asked(review.target, visual)}`;
}

/** What the badge says once pressed: who Alexa is and what she did. */
export function alexaExplanation(
  review: AlexaReview,
  visual: AlexaVisual | null,
): string {
  const name = review.reviewerName;
  if (review.kind === "approved") {
    const checked = visual ? `words and ${visual}` : "words";
    const edit = review.edited ? " She rewrote the words." : "";
    return `${name}, our human CMO, checked this post's ${checked} before posting.${edit}`;
  }
  const remaking = REMAKING[review.target];
  return `${name}, our human CMO, sent this post back for ${asked(review.target, visual ?? "picture")}. ${AGENT_NAME} is ${remaking}, then she checks the post once more.`;
}

/**
 * Alexa's face on a post, with what she did. The piece sheet spells it out;
 * a Calendar card (`compact`) shows only her face over its corner. Hover, a
 * press or the keyboard opens a note that says who she is and what she did,
 * so it reads the same on a phone.
 */
export function AlexaBadge({
  review,
  visual = null,
  compact = false,
}: {
  review: AlexaReview;
  visual?: AlexaVisual | null;
  compact?: boolean;
}) {
  const id = useId();
  const anchor = `--alexa-${id.replace(/\W/g, "")}`;
  const note = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  const label = alexaLabel(review, visual ?? "picture");
  const show = (open: boolean) => {
    const element = note.current;
    if (typeof element?.showPopover !== "function") return;
    if (element.matches(":popover-open") === open) return;
    if (open) element.showPopover();
    else element.hidePopover();
  };
  return (
    <>
      <button
        type="button"
        className={compact ? "alexa-stamp" : "alexa-badge"}
        data-kind={review.kind}
        aria-label={compact ? label : undefined}
        style={{ anchorName: anchor }}
        popoverTarget={id}
        popoverTargetAction="show"
        onMouseEnter={() => show(true)}
        onMouseLeave={() => {
          if (!pressed.current) show(false);
        }}
        onClick={() => {
          pressed.current = true;
        }}
      >
        <span className="alexa-badge-face" aria-hidden="true">
          <img src="/images/alexa.jpg" alt="" loading="lazy" />
          <span className="alexa-badge-check">
            {review.kind === "approved" ? (
              <Check strokeWidth={3} />
            ) : (
              <RotateCw strokeWidth={3} />
            )}
          </span>
        </span>
        {compact ? null : <span>{label}</span>}
      </button>
      <span
        id={id}
        ref={note}
        popover="auto"
        role="note"
        className="alexa-note"
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          if (event.newState === "closed") pressed.current = false;
        }}
      >
        {compact ? <b>{label}</b> : null}
        <span>{alexaExplanation(review, visual)}</span>
      </span>
    </>
  );
}

/**
 * One quiet line on the Calendar that says what Alexa-In-The-Loop is, for
 * an owner who has never heard of it.
 */
export function AlexaInTheLoopNote({ reviewed }: { reviewed: boolean }) {
  return (
    <p className="note alexa-loop-note">
      <span className="alexa-badge-face" aria-hidden="true">
        <img src="/images/alexa.jpg" alt="" loading="lazy" />
      </span>
      <span>
        Alexa, our human CMO, checks each post before it goes out.
        {reviewed ? " Her face on a post shows what she did." : ""}
      </span>
    </p>
  );
}
