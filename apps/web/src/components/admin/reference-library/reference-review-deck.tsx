"use client";

import type { AdminReferenceImage } from "@sokosumi/core-client";
import { ArrowLeft, ArrowRight, CircleHelp, Undo2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useReducer, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Kbd } from "@/components/ui/kbd";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { usePrefersReducedMotion } from "@/hooks/use-media-query";
import {
  claimReferenceImagesAction,
  reviewReferenceImagesAction,
} from "@/lib/actions/admin-reference-library/action";
import { cn } from "@/lib/utils";

import { ReferenceImageMeta } from "./reference-image-meta";
import { REVIEW_PRIORITIES, referenceLibraryParsers } from "./search-params";

type Verdict = "KEPT" | "REMOVED" | "UNSURE";

interface Decision {
  card: AdminReferenceImage;
  status: Verdict;
}

interface DeckState {
  /** `cards[0]` is on screen; the rest wait in review order. */
  cards: AdminReferenceImage[];
  /** The last decisions, newest last; `U` takes back the top one. */
  undo: Decision[];
  /** Verdicts this session, net of failures and undos. */
  count: number;
}

type DeckAction =
  | { type: "decide"; decision: Decision }
  | { type: "failed"; decision: Decision }
  | { type: "undo"; decision: Decision }
  | { type: "undoFailed"; decision: Decision }
  | { type: "claimed"; cards: AdminReferenceImage[] };

const UNDO_LIMIT = 20;
const CLAIM_SIZE = 20;
const REFILL_AT = 5;
const PREFETCH = 3;
const SLIDE_MS = 180;

function without(cards: AdminReferenceImage[], id: string) {
  return cards.filter((card) => card.id !== id);
}

function deckReducer(state: DeckState, action: DeckAction): DeckState {
  switch (action.type) {
    case "decide":
      return {
        cards: without(state.cards, action.decision.card.id),
        undo: [...state.undo, action.decision].slice(-UNDO_LIMIT),
        count: state.count + 1,
      };
    case "failed":
      // Already undone: the card is back and nothing is left to revert.
      if (!state.undo.includes(action.decision)) return state;
      return {
        cards: [
          action.decision.card,
          ...without(state.cards, action.decision.card.id),
        ],
        undo: state.undo.filter((entry) => entry !== action.decision),
        count: state.count - 1,
      };
    case "undo":
      if (state.undo.at(-1) !== action.decision) return state;
      return {
        cards: [
          action.decision.card,
          ...without(state.cards, action.decision.card.id),
        ],
        undo: state.undo.slice(0, -1),
        count: state.count - 1,
      };
    case "undoFailed":
      // The server still holds the verdict; leave the card only if it is
      // still waiting here.
      if (!state.cards.some((card) => card.id === action.decision.card.id)) {
        return state;
      }
      return {
        cards: without(state.cards, action.decision.card.id),
        undo: [...state.undo, action.decision].slice(-UNDO_LIMIT),
        count: state.count + 1,
      };
    case "claimed": {
      // A claim returns the reviewer's own leased cards first, with fresh
      // signed URLs: refresh the ones held here, skip ones already decided.
      const fresh = new Map(action.cards.map((card) => [card.id, card]));
      const held = new Set([
        ...state.cards.map((card) => card.id),
        ...state.undo.map((entry) => entry.card.id),
      ]);
      return {
        ...state,
        cards: [
          ...state.cards.map((card) => fresh.get(card.id) ?? card),
          ...action.cards.filter((card) => !held.has(card.id)),
        ],
      };
    }
  }
}

const SLIDE_CLASS: Record<Verdict, string> = {
  KEPT: "slide-out-to-right-16",
  REMOVED: "slide-out-to-left-16",
  UNSURE: "slide-out-to-bottom-8",
};

/** Typing, an open menu or dialog, or arrows inside a widget keep their keys. */
function keyBelongsElsewhere(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    target.closest('[role="listbox"],[role="menu"],[role="dialog"]')
  ) {
    return true;
  }
  return (
    event.key.startsWith("Arrow") &&
    target.closest(
      '[role="group"],[role="radiogroup"],[role="tablist"],[role="toolbar"]',
    ) !== null
  );
}

interface ReferenceReviewDeckProps {
  initialCards: AdminReferenceImage[];
  /** One priority, or null for the default queue (priorities 1–3). */
  priority: (typeof REVIEW_PRIORITIES)[number] | null;
  kind: string | null;
  progress: { reviewed: number; total: number };
}

export function ReferenceReviewDeck({
  initialCards,
  priority,
  kind,
  progress,
}: ReferenceReviewDeckProps) {
  const t = useTranslations("App.Admin.ReferenceLibrary");
  const formatter = useFormatter();
  const reducedMotion = usePrefersReducedMotion();
  const [, setPriority] = useQueryState(
    "priority",
    referenceLibraryParsers.priority.withOptions({
      shallow: false,
      history: "push",
    }),
  );

  const [state, dispatch] = useReducer(deckReducer, {
    cards: initialCards,
    undo: [],
    count: 0,
  });
  const [leaving, setLeaving] = useState<Decision | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const claimingRef = useRef(false);
  const retriedRef = useRef(new Set<string>());
  const slideTimer = useScheduledTimeout();

  const current = state.cards[0] ?? null;
  const behind = state.cards.slice(1, 1 + PREFETCH);

  async function claim() {
    if (claimingRef.current) return;
    claimingRef.current = true;
    setClaiming(true);
    try {
      const result = await claimReferenceImagesAction({
        input: {
          limit: CLAIM_SIZE,
          ...(priority ? { priorities: [priority] } : {}),
          ...(kind ? { kind } : {}),
        },
      });
      if (!result.ok) {
        toast.error(t("claimFailed"));
        return;
      }
      dispatch({ type: "claimed", cards: result.value });
    } finally {
      claimingRef.current = false;
      setClaiming(false);
    }
  }

  async function send(decision: Decision) {
    const result = await reviewReferenceImagesAction({
      input: { ids: [decision.card.id], status: decision.status },
    });
    if (!result.ok) {
      toast.error(t("reviewFailed"));
      dispatch({ type: "failed", decision });
    }
  }

  function decide(status: Verdict) {
    if (!current) return;
    const decision = { card: current, status };
    dispatch({ type: "decide", decision });
    setAnnouncement(t(`announce.${status}`, { title: titleOf(current) }));
    if (!reducedMotion) {
      setLeaving(decision);
      slideTimer.schedule(() => setLeaving(null), SLIDE_MS);
    }
    if (state.cards.length - 1 <= REFILL_AT) void claim();
    void send(decision);
  }

  async function undo() {
    const decision = state.undo.at(-1);
    if (!decision) return;
    slideTimer.cancel();
    setLeaving(null);
    dispatch({ type: "undo", decision });
    setAnnouncement(t("announce.PENDING", { title: titleOf(decision.card) }));
    const result = await reviewReferenceImagesAction({
      input: { ids: [decision.card.id], status: "PENDING" },
    });
    if (!result.ok) {
      toast.error(t("undoFailed"));
      dispatch({ type: "undoFailed", decision });
    }
  }

  function handleImageError(card: AdminReferenceImage) {
    // A signed URL lives 30 minutes; a claim signs the held cards again once.
    if (retriedRef.current.has(card.id)) {
      setBroken((prev) => new Set(prev).add(card.id));
      return;
    }
    retriedRef.current.add(card.id);
    void claim();
  }

  function titleOf(card: AdminReferenceImage) {
    return card.title || t("untitled");
  }

  useEventListener("window", "keydown", (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (keyBelongsElsewhere(event)) return;

    const key = event.key.toLowerCase();
    const verdict: Verdict | null =
      key === "arrowright" || key === "k"
        ? "KEPT"
        : key === "arrowleft" || key === "j"
          ? "REMOVED"
          : key === "s"
            ? "UNSURE"
            : null;
    if (verdict && current) {
      event.preventDefault();
      decide(verdict);
    } else if (key === "u") {
      event.preventDefault();
      void undo();
    }
  });

  const nextPriority =
    REVIEW_PRIORITIES.find((candidate) => priority && candidate > priority) ??
    null;

  return (
    <div className="space-y-4">
      <section
        className={cn(
          HOLDER_CLASS,
          "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3",
        )}
      >
        <p className="text-sm font-medium tabular-nums">
          {t("progress", {
            reviewed: formatter.number(progress.reviewed + state.count),
            total: formatter.number(progress.total),
          })}
        </p>
        {state.count > 0 && (
          <Badge variant="muted">
            {t("sessionCount", { count: formatter.number(state.count) })}
          </Badge>
        )}
        <p className="text-muted-foreground ml-auto hidden text-xs md:block">
          {t("shortcutsHint")}
        </p>
      </section>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      <section className={cn(HOLDER_CLASS, "p-3")}>
        {current ? (
          <div className="space-y-3">
            <div className="relative pb-3">
              {/* The next cards wait behind, their images already loading. */}
              {behind.map((card, index) => (
                <div
                  key={card.id}
                  aria-hidden="true"
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    "pointer-events-none absolute inset-y-0 overflow-hidden",
                    index === 0
                      ? "inset-x-2 translate-y-1.5"
                      : "inset-x-4 translate-y-3",
                  )}
                >
                  {card.imageUrl && (
                    <img
                      src={card.imageUrl}
                      alt=""
                      loading="eager"
                      className="size-full object-contain opacity-0"
                    />
                  )}
                </div>
              ))}

              <CardFace
                key={current.id}
                card={current}
                title={titleOf(current)}
                broken={broken.has(current.id)}
                onImageError={() => handleImageError(current)}
              />

              {leaving && (
                <div
                  aria-hidden="true"
                  inert
                  className={cn(
                    "pointer-events-none absolute inset-0 z-20",
                    "animate-out fade-out fill-mode-forwards duration-180 ease-out",
                    SLIDE_CLASS[leaving.status],
                  )}
                >
                  <CardFace
                    card={leaving.card}
                    title={titleOf(leaving.card)}
                    broken={broken.has(leaving.card.id)}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                disabled={state.undo.length === 0}
                onClick={() => void undo()}
              >
                <Undo2 aria-hidden />
                {t("actions.undo")}
                <Kbd className="text-muted-foreground hidden sm:inline">U</Kbd>
              </Button>
              <div className="grid grid-cols-3 gap-2 sm:ml-auto sm:flex">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => decide("REMOVED")}
                >
                  <ArrowLeft aria-hidden />
                  {t("actions.remove")}
                  <Kbd className="text-muted-foreground hidden sm:inline">
                    J
                  </Kbd>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => decide("UNSURE")}
                >
                  <CircleHelp aria-hidden />
                  {t("actions.unsure")}
                  <Kbd className="text-muted-foreground hidden sm:inline">
                    S
                  </Kbd>
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => decide("KEPT")}
                >
                  {t("actions.keep")}
                  <ArrowRight aria-hidden />
                  <Kbd className="hidden sm:inline">K</Kbd>
                </Button>
              </div>
            </div>
          </div>
        ) : claiming ? (
          <p className="text-muted-foreground py-16 text-center text-sm">
            {t("loadingCards")}
          </p>
        ) : (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <h2 className="text-lg font-semibold tracking-tight">
              {t("emptyTitle")}
            </h2>
            <p className="text-muted-foreground max-w-prose text-sm">
              {t("emptyDescription")}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {state.undo.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void undo()}
                >
                  <Undo2 aria-hidden />
                  {t("actions.undo")}
                </Button>
              )}
              {nextPriority && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void setPriority(nextPriority)}
                >
                  {t("nextPriority", { priority: nextPriority })}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

interface CardFaceProps {
  card: AdminReferenceImage;
  title: string;
  broken: boolean;
  onImageError?: () => void;
}

function CardFace({ card, title, broken, onImageError }: CardFaceProps) {
  const t = useTranslations("App.Admin.ReferenceLibrary");
  return (
    <article
      className={cn(
        HOLDER_ITEM_CLASS,
        "relative z-10 grid overflow-hidden lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
      )}
    >
      <div className="bg-muted flex h-80 items-center justify-center p-3 sm:h-96 lg:h-[60dvh]">
        {card.imageUrl && !broken ? (
          <img
            key={card.imageUrl}
            src={card.imageUrl}
            alt={title}
            loading="eager"
            onError={onImageError}
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("imageUnavailable")}
          </p>
        )}
      </div>
      <div className="space-y-4 p-5">
        <h2 className="text-lg font-semibold tracking-tight text-balance">
          {title}
        </h2>
        <ReferenceImageMeta image={card} />
      </div>
    </article>
  );
}
