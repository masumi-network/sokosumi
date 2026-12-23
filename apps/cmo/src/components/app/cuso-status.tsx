"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { useTimeout } from "../../hooks/effects/use-timeout";
import { useMediaQuery } from "../../hooks/use-media-query";

import { AGENT_NAME } from "../../lib/agent";
import { dayName, nextWeeklyReview } from "../../lib/page-lead";
import { pointAtNeeds } from "../../lib/point-at-needs";
import { liveMonthGeneration, onlyLaterPostsLeft } from "../../lib/production";
import { strategyApproved } from "../../lib/strategy";
import {
  type CusoPose,
  cusoPose,
  cusoState,
  cusoStatus,
} from "../../lib/thread";
import {
  gapReason,
  monthGap,
  monthMade,
  type NeedsYou,
  postCount,
  todayAttention,
} from "../../lib/today";
import type { View } from "../../lib/views";
import { ART_CLIP, type CusoArt, type CusoClip } from "../cuso";
import { CusoVideo } from "../cuso-video";
import { useHoverNote } from "./hover-note";
import { cmoPause } from "./paused";
import { ViewLink } from "./view-link";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/** Fallback drawing per fallback pose when a more specific mood does not apply. */
const POSE_ART: Record<CusoPose, CusoArt> = {
  reading: "researching",
  thinking: "thinking",
  reporting: "friendly",
  done: "correct",
  "needs-you": "pointing",
};

/** What his pill means, shown when the owner hovers or focuses it. */
export interface MoodNote {
  title: string;
  body?: string;
  /** Each thing waiting on the owner, by its Today title. */
  items?: string[];
}

interface Mood {
  pose: CusoPose;
  art: CusoArt;
  clip: CusoClip;
  line: string;
  needs: number;
  /** He is at work: reading, thinking, planning, writing, or making visuals. */
  busy: boolean;
  /** The month or setup stopped, paused, or could not start: no page line hides it. */
  alarm: boolean;
  /** Why the pill says what it says; null while nothing is wrong. */
  note: MoodNote | null;
}

/** "148 of 169 made": aligns with Core's live production counts when active so sidebar and banner agree. */
function madeLine(overview: CmoOverview): string {
  const { production } = overview;
  if (production.total > 0) {
    const ready = Math.min(production.total, production.ready);
    return `${ready} of ${production.total} made`;
  }
  const { ready, total } = monthMade(overview);
  return `${ready} of ${total} made`;
}

/** A Today row as his note: its title and what it says. */
function itemNote(item: NeedsYou | undefined): MoodNote | null {
  return item ? { title: item.title, body: item.detail } : null;
}

/** "One thing needs you" or "3 things need you". */
function needsLine(count: number): string {
  return count === 1 ? "One thing needs you" : `${count} things need you`;
}

/** Everything waiting on the owner, the same rows Today shows. */
function needsNote(needs: NeedsYou[], missing: Entry[]): MoodNote {
  return {
    title: needsLine(needs.length + missing.length),
    items: [
      ...needs.map((item) => item.title),
      ...missing.map(
        (entry) =>
          `First ${entry.channel.toLowerCase() === "x" ? "reply" : "comment"} ${
            entry.firstCommentStatus === "failed"
              ? "not sent"
              : entry.firstCommentStatus === "manual"
                ? "missing"
                : "unconfirmed"
          }: ${entry.title}`,
      ),
    ],
    body: "Today lists each one.",
  };
}

/**
 * A stopped month, said by how much of it is made. Most of it made, he names
 * what is missing ("4 posts not created yet"); otherwise that it stopped.
 */
function stoppedMood(
  overview: CmoOverview,
  now: Date,
  needs: number,
): Omit<Mood, "needs"> {
  const gap = monthGap(overview, now);
  if (gap?.mostly) {
    return {
      pose: "reporting",
      art: "friendly",
      clip: ART_CLIP.friendly,
      line: `${postCount(gap.missing)} ${gap.givenUp ? "couldn't be created" : "not created yet"}`,
      busy: false,
      alarm: true,
      note: {
        title: `${gap.ready} of ${gap.total} posts are created`,
        body: `${gapReason(gap)} ${needs === 0 ? "Nothing for you to do." : `${needsLine(needs)} on Today.`}`,
      },
    };
  }
  const { ready, total } = gap ?? monthMade(overview, now);
  return {
    pose: "thinking",
    art: "confused",
    clip: "confused",
    line: gap?.givenUp
      ? "Month unfinished"
      : `Month stopped at ${ready} of ${total}`,
    busy: false,
    alarm: true,
    note: {
      title: `Your month stopped at ${ready} of ${total} posts`,
      body: gap ? gapReason(gap) : undefined,
    },
  };
}

/** Pick Cuso's stage art and clip for active month production. */
function productionVisual(overview: CmoOverview): {
  art: CusoArt;
  clip: CusoClip;
  line: string;
} {
  const live = liveMonthGeneration(overview);
  if (live?.stage === "planning" || overview.production.state === "planning") {
    return { art: "idea", clip: "idea", line: "Planning your month" };
  }
  if (live?.stage === "media") {
    return { art: "creating", clip: "create", line: madeLine(overview) };
  }
  if (live?.stage === "scheduling") {
    return { art: "correct", clip: "correct", line: madeLine(overview) };
  }
  if (!live && onlyLaterPostsLeft(overview)) {
    return { art: "creating", clip: "create", line: "Next days ready" };
  }
  return { art: "writing", clip: "write", line: madeLine(overview) };
}

/** Cuso's state: his pose, animation clip, and the one line he says about it. */
export function cusoMood(overview: CmoOverview, now: Date = new Date()): Mood {
  const {
    needs: needItems,
    missing,
    share,
    count: needs,
  } = todayAttention(overview, now);
  const state = cusoState(overview);
  const { production } = overview;
  const approved = strategyApproved(overview);
  const pause = approved ? cmoPause(overview) : null;
  const outOfCredits = approved && overview.billing.availableCredits <= 0;

  if (overview.learning === "failed") {
    return {
      pose: "needs-you",
      art: "confused",
      clip: "confused",
      line: cusoStatus(overview),
      needs,
      busy: false,
      alarm: true,
      note: itemNote(needItems.find((item) => item.id === "learning")),
    };
  }

  if (pause !== null) {
    return {
      pose: "needs-you",
      art: "confused",
      clip: "confused",
      line: pause === "fixPayment" ? "Payment failed" : "Paused",
      needs,
      busy: false,
      alarm: true,
      note:
        pause === "fixPayment"
          ? {
              title: "I'm paused: the last payment failed",
              body: "I start again once it goes through.",
            }
          : {
              title: "I'm paused: there's no CMO plan yet",
              body: "I start again once a plan is paid.",
            },
    };
  }

  if (outOfCredits) {
    return {
      pose: "needs-you",
      art: "confused",
      clip: "confused",
      line: needs > 1 ? `${needs} things need you` : "Out of credits",
      needs,
      busy: false,
      alarm: true,
      note:
        needs > 1
          ? needsNote(needItems, missing)
          : itemNote(needItems.find((item) => item.id === "credits")),
    };
  }

  if (production.state === "stuck") {
    return { ...stoppedMood(overview, now, needs), needs };
  }

  if (production.state === "paused") {
    return {
      pose: "needs-you",
      art: "watching",
      clip: "watch",
      line: cusoStatus(overview),
      needs,
      busy: false,
      alarm: false,
      note: {
        title: "Your month is paused",
        body: "You asked me to pause. I make no new posts until you tell me to go on. Scheduled posts still go out.",
      },
    };
  }

  if (production.state === "blocked") {
    const started = production.ready > 0 || production.written > 0;
    return {
      pose: "thinking",
      art: "confused",
      clip: "confused",
      line: started ? "Couldn't resume" : cusoStatus(overview),
      needs,
      busy: false,
      alarm: true,
      note: {
        title: started
          ? "I couldn't resume this month's posts yet"
          : "I couldn't start this month's posts yet",
        body: `I keep trying every ten minutes. ${needs === 0 ? "Nothing for you to do." : `${needsLine(needs)} on Today.`}`,
      },
    };
  }

  if (
    state === "waiting-channel" &&
    (needs === 0 || (needs === 1 && needItems[0]?.id === "connect"))
  ) {
    return {
      pose: "needs-you",
      art: "watching",
      clip: "watch",
      line: cusoStatus(overview),
      needs,
      busy: false,
      alarm: false,
      note: itemNote(needItems.find((item) => item.id === "connect")) ?? {
        title: "No social account connected yet",
        body: "Connect one in Channels and I start posting your month.",
      },
    };
  }

  // Posting by hand, today's posts are the owner's plan, not a problem.
  if (share > 0 && needs === share) {
    return {
      pose: "reporting",
      art: "pointing",
      clip: "point",
      line: `${postCount(share)} to share today`,
      needs,
      busy: false,
      alarm: false,
      note: {
        title: `${postCount(share)} to share today`,
        body: "Today lists each one. Post it, then tick Posted.",
      },
    };
  }

  if (needs > 0) {
    return {
      pose: "needs-you",
      art: "pointing",
      clip: "point",
      line: needsLine(needs),
      needs,
      busy: false,
      alarm: false,
      note:
        needs === 1 && needItems[0]
          ? itemNote(needItems[0])
          : needsNote(needItems, missing),
    };
  }

  if (state === "learning") {
    return {
      pose: "reading",
      art: "researching",
      clip: "research",
      line: cusoStatus(overview),
      needs: 0,
      busy: true,
      alarm: false,
      note: null,
    };
  }

  const generating =
    production.state === "planning" ||
    production.state === "running" ||
    production.state === "starting";
  if (generating) {
    const visual = productionVisual(overview);
    return {
      pose: "reading",
      art: visual.art,
      clip: visual.clip,
      line: visual.line,
      needs: 0,
      busy: true,
      alarm: false,
      note: null,
    };
  }

  if (state === "planning") {
    return {
      pose: "thinking",
      art: "idea",
      clip: "idea",
      line: cusoStatus(overview),
      needs: 0,
      busy: true,
      alarm: false,
      note: null,
    };
  }

  if (overview.work?.kind === "research") {
    return {
      pose: "reading",
      art: "researching",
      clip: "research",
      line: cusoStatus(overview),
      needs: 0,
      busy: true,
      alarm: false,
      note: null,
    };
  }

  if (state === "working" || overview.work?.status === "running") {
    return {
      pose: "thinking",
      art: "thinking",
      clip: "think",
      line: cusoStatus(overview),
      needs: 0,
      busy: true,
      alarm: false,
      note: null,
    };
  }

  const pose = cusoPose(overview, now);
  const art = POSE_ART[pose];
  return {
    pose,
    art,
    clip: ART_CLIP[art],
    line: cusoStatus(overview),
    needs: 0,
    busy: false,
    alarm: false,
    note: null,
  };
}

/** What he says about the page the owner is on, while nothing needs them. */
function pageLine(view: View, overview: CmoOverview, now: Date): string | null {
  switch (view) {
    case "chat":
      return "I'm listening";
    case "calendar": {
      const scheduled = overview.posts.scheduled;
      return scheduled > 0
        ? `${scheduled === 1 ? "1 post is" : `${scheduled} posts are`} scheduled`
        : null;
    }
    case "results": {
      const review = nextWeeklyReview(overview);
      return review
        ? `Next numbers ${dayName(review.at, review.zone ?? overview.timeZone, now)}`
        : null;
    }
    case "strategy":
      return overview.strategy ? "This is how we win" : null;
    case "brain":
      return overview.brandBrain ? "Tell me if I got you wrong" : null;
    case "competitors":
      return "I check them every week";
    case "trends":
      return "Watching what works right now";
    case "seo":
      return "I check your site every week";
    case "settings":
      return "All set up";
    default:
      return null;
  }
}

/**
 * What the sidebar's Cuso shows on a page: his animation stays driven by his
 * actual state across page switches; when idle, his pill line speaks about
 * the page the owner is on.
 */
export function cusoBubble(
  overview: CmoOverview,
  view: View,
  now: Date = new Date(),
): Mood {
  const mood = cusoMood(overview, now);
  if (
    mood.needs > 0 ||
    mood.busy ||
    mood.alarm ||
    cusoState(overview) === "waiting-channel"
  ) {
    return mood;
  }
  return {
    ...mood,
    line: pageLine(view, overview, now) ?? mood.line,
  };
}

/** How long a passing pose holds before he settles back. */
export const MOMENT_MS = { correct: 2600 } as const;

/**
 * A passing pose on top of his state: he shows his check mark briefly when
 * active work just finished. Page switches never interrupt his animation, and
 * without motion he keeps the pose of his state.
 */
export function useCusoMoment(
  art: CusoArt,
  busy: boolean,
): { art: CusoArt; clip: CusoClip } {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)", true);
  const [seenBusy, setSeenBusy] = useState(busy);
  const [moment, setMoment] = useState<keyof typeof MOMENT_MS | null>(null);
  if (seenBusy !== busy) {
    setSeenBusy(busy);
    setMoment(seenBusy && !busy ? "correct" : null);
  }
  useTimeout(() => setMoment(null), moment ? MOMENT_MS[moment] : null);
  const activeArt = still || !moment ? art : moment;
  return {
    art: activeArt,
    clip: ART_CLIP[activeArt],
  };
}

/** His note: what the pill means, what waits, what happens next. */
function NoteBody({ note }: { note: MoodNote }) {
  return (
    <>
      <b>{note.title}</b>
      {note.items && note.items.length > 0 ? (
        <ul className="hover-note-items">
          {note.items.map((item, index) => (
            // Two rows can share a title: a video's copies per network.
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : null}
      {note.body ? <span>{note.body}</span> : null}
    </>
  );
}

interface CusoStatusProps {
  overview: CmoOverview;
  /** The page the owner is on: his pill speaks about it. */
  view: View;
  /** The time "just filed" counts from; tests and the preview pin it. */
  now?: Date;
  /** Opens Today, where everything that needs the owner is. */
  onOpen: (view: View) => void;
}

/**
 * Cuso at the foot of the sidebar on every page: compact animated character
 * standing on the Iris stage. His pill says what he is doing and links to
 * Today. Clicking only acts on the pill; hovering the stage makes him hop.
 */
export function CusoStatus({
  overview,
  view,
  now = new Date(),
  onOpen,
}: CusoStatusProps) {
  const mood = cusoBubble(overview, view, now);
  const { pose, line } = mood;
  const { art, clip } = useCusoMoment(mood.art, mood.busy);
  const [hopping, setHopping] = useState(false);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)", true);
  const working = pose === "reading" || pose === "thinking";
  const hover = useHoverNote();
  const noteProps = mood.note ? hover.triggerProps : {};
  const words = (
    <>
      <span
        className={working ? "ob-box-dot" : "cuso-dot"}
        aria-hidden="true"
      />
      {line}
    </>
  );

  return (
    <div
      className="cuso-status"
      data-pose={pose}
      data-art={art}
      data-clip={clip}
      data-alarm={mood.alarm ? "" : undefined}
      onPointerEnter={() => {
        if (!still) setHopping(true);
      }}
    >
      {view === "today" && mood.needs > 0 ? (
        // On Today his pill points at what needs the owner.
        <button
          type="button"
          className="cuso-says"
          aria-label={`${AGENT_NAME}: ${line}. Show it`}
          {...noteProps}
          onClick={() => pointAtNeeds()}
        >
          {words}
        </button>
      ) : view === "today" ? (
        <p className="cuso-says" role="status" {...noteProps}>
          <span className="sr-only">{AGENT_NAME}: </span>
          {words}
        </p>
      ) : (
        <ViewLink
          view="today"
          open={(next) => {
            onOpen(next);
            if (mood.needs > 0) pointAtNeeds();
          }}
          className="cuso-says"
          aria-label={`${AGENT_NAME}: ${line}. Open Today`}
          {...noteProps}
        >
          {words}
        </ViewLink>
      )}
      {mood.note ? hover.note(<NoteBody note={mood.note} />) : null}
      <span className="cuso-figure" aria-hidden="true">
        <span
          className="cuso-figure-hop"
          data-hop={hopping ? "" : undefined}
          onAnimationEnd={() => setHopping(false)}
        >
          <span
            key={clip}
            className="cuso-figure-stage"
            data-art={art}
            data-clip={clip}
          >
            <CusoVideo
              clip={clip}
              fallback={art}
              size={168}
              fluid
              className="cuso-stage-video"
            />
          </span>
        </span>
      </span>
    </div>
  );
}
