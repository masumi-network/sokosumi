"use client";

import type { SeoAuditChatTurn } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  ChevronRight,
  ClipboardPlus,
  ListChecks,
  PencilLine,
  Play,
  Plus,
  RotateCw,
  Settings2,
  User,
} from "lucide-react";
import { useReducedMotion } from "motion/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useRef, useState } from "react";
import { AssistantOrb } from "@/components/aurora-orb";
import { Button } from "@/components/ui/button";
import type { AuroraOrbEvent } from "@/hooks/effects/use-aurora-orb-canvas";
import { useTimeout } from "@/hooks/effects/use-timeout";
import type { OrbExpression } from "@/lib/aurora-orb";
import { cn } from "@/lib/utils";
import { SeoActionDialog } from "./seo-agent-steps";
import { SeoChatReply } from "./seo-chat-reply";
import { SeoConnectionButton } from "./seo-connection-button";
import { SeoDate } from "./seo-date";
import { seoOverviewModel } from "./seo-overview-model";
import {
  canDraftSeoAction,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import {
  type SeoDialog,
  type SeoWorkspaceModel,
  seoActionKey,
} from "./use-seo-workspace";

const ACTION_LABELS = {
  page: "addPage",
  keyword: "keywords.add",
  competitor: "competitors.add",
  analysis: "runAnalysis",
  statistics: "manageStatistics",
  page_change: "pageChange.title",
} as const;
const ACTION_ICONS = {
  page: Plus,
  keyword: Plus,
  competitor: Plus,
  analysis: Play,
  statistics: Settings2,
  page_change: PencilLine,
} as const;
/** One seed, so the SEO agent has the same face in every Audit. */
const SEO_AGENT_SEED = "sokosumi-seo-agent";
/** The orb draws at this size; its class sets the size on screen. */
const ORB_DRAW_PX = 64;

const ORB_EASTER_REACTIONS: readonly {
  expr: OrbExpression;
  quipKey: "quip0" | "quip1" | "quip2" | "quip3";
}[] = [
  { expr: "wink", quipKey: "quip0" },
  { expr: "happy", quipKey: "quip1" },
  { expr: "surprised", quipKey: "quip2" },
  { expr: "focused", quipKey: "quip3" },
];

/** Duration (ms) a click reaction stays animated and displays its micro-quip. */
const ORB_REACTION_MS = 2800;
/** Calm idle breathing speed at rest; ramps smoothly to lively speed on hover, click, or thinking. */
const ORB_IDLE_SPEED = 0.35;
const ORB_ACTIVE_SPEED = 1.2;

/**
 * The SEO agent's face. Stays still at rest to save frames when non-interactive or reduced-motion;
 * interactive orbs keep a continuous calm idle loop and smoothly wake with lively expressions + short quips on hover/click.
 */
export function SeoAgentOrb({
  thinking = false,
  interactive = true,
  quipPlacement = "top",
  className,
}: {
  thinking?: boolean;
  /** Decorative inline icons inside headings disable interaction to keep semantic HTML valid. */
  interactive?: boolean;
  /** Place the click quip beside or below the orb when rendered near the top edge of a sheet header. */
  quipPlacement?: "top" | "bottom" | "right";
  className?: string;
}) {
  const t = useTranslations("App.Seo.chat");
  // The orb's own loop does not read the motion setting, so it stays still here.
  const still = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [reaction, setReaction] = useState<{
    event: AuroraOrbEvent;
    quipKey: "quip0" | "quip1" | "quip2" | "quip3";
  } | null>(null);
  const clickCountRef = useRef(0);

  useTimeout(
    () => setReaction(null),
    reaction ? ORB_REACTION_MS : null,
    reaction?.event.nonce,
  );

  if (!interactive) {
    return (
      <AssistantOrb
        seed={SEO_AGENT_SEED}
        size={ORB_DRAW_PX}
        animate={thinking && !still}
        speed={thinking ? ORB_ACTIVE_SPEED : ORB_IDLE_SPEED}
        expression={thinking ? "thinking" : "idle"}
        className={cn(
          "ring-border size-8 shrink-0 rounded-full ring-1",
          className,
        )}
      />
    );
  }

  const handleClick = () => {
    const nextIndex = clickCountRef.current % ORB_EASTER_REACTIONS.length;
    clickCountRef.current += 1;
    const picked = ORB_EASTER_REACTIONS[nextIndex];
    const nonce = clickCountRef.current;
    setReaction({
      event: { expr: picked.expr, nonce, ms: 1600 },
      quipKey: picked.quipKey,
    });
  };

  const awake = thinking || hovered || Boolean(reaction);
  const speed = awake ? ORB_ACTIVE_SPEED : ORB_IDLE_SPEED;
  const expression: OrbExpression = thinking
    ? "thinking"
    : reaction
      ? reaction.event.expr
      : hovered
        ? "curious"
        : "idle";

  return (
    <span className={cn("relative inline-flex size-8 shrink-0", className)}>
      <button
        type="button"
        aria-label={t("orbAria")}
        data-testid="seo-agent-orb"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        onClick={handleClick}
        className="focus-visible:ring-ring hover:ring-control-border ring-border hit-area relative inline-flex size-full cursor-pointer items-center justify-center rounded-full ring-1 transition-transform duration-300 ease-out outline-none hover:scale-105 active:scale-95 focus-visible:ring-2 motion-reduce:transform-none"
      >
        <AssistantOrb
          seed={SEO_AGENT_SEED}
          size={ORB_DRAW_PX}
          animate={!still}
          speed={speed}
          expression={expression}
          event={reaction?.event ?? null}
          className="size-full rounded-full"
        />
      </button>
      <span
        role="status"
        aria-live="polite"
        data-testid={reaction ? "seo-agent-orb-quip" : undefined}
        className={cn(
          "pointer-events-none absolute z-20 whitespace-nowrap",
          quipPlacement === "bottom"
            ? "start-0 top-full mt-1.5"
            : quipPlacement === "right"
              ? "start-full top-1/2 ms-2 -translate-y-1/2"
              : "-top-8 start-0",
          reaction
            ? "bg-popover border-control-border text-foreground text-2xs content-in rounded-full border px-2.5 py-0.5 font-medium shadow-xs"
            : "sr-only",
        )}
      >
        {reaction ? t(`orbQuips.${reaction.quipKey}`) : ""}
      </span>
    </span>
  );
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function graphemes(text: string): string[] {
  if (GRAPHEME_SEGMENTER) {
    return Array.from(GRAPHEME_SEGMENTER.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

function memberInitials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) {
    return graphemes(parts[0]).slice(0, 2).join("").toUpperCase();
  }
  const first = graphemes(parts[0])[0] ?? "";
  const last = graphemes(parts[parts.length - 1])[0] ?? "";
  return `${first}${last}`.toUpperCase();
}

/** Calm neutral surface for teammate bubbles so multi-member org threads stay quiet and legible. */
const TEAMMATE_BUBBLE_SURFACE = "bg-quinary";

function MemberAvatar({
  name,
  className,
}: {
  name: string | null | undefined;
  className?: string;
}) {
  const initials = memberInitials(name);
  return (
    <span
      aria-hidden
      className={cn(
        "bg-quinary border-border text-foreground inline-flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold select-none",
        className,
      )}
    >
      {initials || <User className="text-muted-foreground size-4" />}
    </span>
  );
}

/** A question longer than this folds to three lines until the reader opens it. */
const QUESTION_PREVIEW_CHARS = 200;

function TurnQuestion({ text, mine = true }: { text: string; mine?: boolean }) {
  const t = useTranslations("App.Seo.chat");
  const [open, setOpen] = useState(false);
  const long = text.length > QUESTION_PREVIEW_CHARS;
  return (
    <>
      <p
        className={cn(
          "text-sm whitespace-pre-wrap break-words",
          long && !open && "line-clamp-3",
        )}
      >
        {text}
      </p>
      {long ? (
        <Button
          variant="link"
          size="sm"
          className={cn(
            "h-auto px-0 py-1 text-xs underline underline-offset-2",
            mine ? "text-secondary-foreground" : "text-foreground",
          )}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {t(open ? "showLess" : "showMore")}
        </Button>
      ) : null}
    </>
  );
}

function ChatActions({
  turn,
  model,
}: {
  turn: SeoAuditChatTurn;
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const [inspectedActionKey, setInspectedActionKey] = useState<string | null>(
    null,
  );
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const jumpingToActionsRef = useRef(false);
  const overview = seoOverviewModel(model.data);
  const inspectedAction = inspectedActionKey
    ? model.data.actions.find(
        (action) => seoActionKey(action) === inspectedActionKey,
      )
    : undefined;
  if (inspectedActionKey && !inspectedAction) setInspectedActionKey(null);
  const now = useSeasonalClock(
    turn.actions.some(
      (action) =>
        action.kind === "task" && action.actionId.startsWith("seasonal:"),
    ),
  );
  const tasks: ReactNode[] = [];
  const buttons: ReactNode[] = [];
  turn.actions.forEach((action, index) => {
    if (action.kind === "connect") {
      buttons.push(
        <SeoConnectionButton
          key={`${action.provider}:${index}`}
          provider={action.provider}
          onConnected={() => {
            void model.result.refetch();
          }}
        />,
      );
      return;
    }
    if (action.kind === "task") {
      // The reply is history; the current workspace decides whether the action still exists.
      // Opportunity IDs stay stable across syncs; a fix belongs to one report.
      const current = model.data.actions.find(
        (row) =>
          row.id === action.actionId &&
          (row.kind === "opportunity" ||
            row.observationId === action.observationId),
      );
      if (!current) return;
      // One list row per task: clicking the title previews full action details in a popup;
      // the trailing button creates or opens its Task directly.
      tasks.push(
        <li
          key={`${action.actionId}:${index}`}
          className="hover:bg-accent flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-0.5 transition-colors"
        >
          <button
            type="button"
            onClick={(event) => {
              dialogTriggerRef.current = event.currentTarget;
              jumpingToActionsRef.current = false;
              setInspectedActionKey(seoActionKey(current));
            }}
            className="focus-visible:ring-ring group flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-sm py-2 text-start text-sm break-words outline-none hover:underline focus-visible:ring-2 md:min-h-8"
          >
            <ListChecks
              aria-hidden
              className="text-muted-foreground size-3.5 shrink-0"
            />
            <span className="min-w-0 flex-1">{current.title}</span>
            <ChevronRight
              aria-hidden
              className="text-muted-foreground size-3.5 shrink-0"
            />
          </button>
          {current.taskId ? (
            <Button asChild size="sm" variant="ghost" className="shrink-0">
              <Link
                href={`/tasks/${encodeURIComponent(current.taskId)}`}
                aria-label={`${t("openTask")}: ${current.title}`}
              >
                <ArrowUpRight />
                {t("openTask")}
              </Link>
            </Button>
          ) : canDraftSeoAction(model.data, current, now) ? (
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              // The visible words are the same on every row; the name says which task.
              aria-label={t("chat.createTask", { title: current.title })}
              loading={model.pending}
              onClick={() => {
                void model.createActionTask(current);
              }}
            >
              <ClipboardPlus />
              {t("actions.createTask")}
            </Button>
          ) : null}
        </li>,
      );
      return;
    }
    // Older replies may still suggest the removed report import.
    if (
      action.dialog === "import" ||
      (action.dialog === "analysis" &&
        !model.data.availableActions.canRequestAnalysis)
    )
      return;
    const Icon = ACTION_ICONS[action.dialog];
    // A newer Core can name a dialog this build does not have.
    if (!Icon) return;
    buttons.push(
      <Button
        key={`${action.dialog}:${index}`}
        variant="outline"
        size="sm"
        disabled={!model.data.availableActions.canEdit}
        onClick={() => {
          model.setChatOpen(false);
          model.setDialog(action.dialog as SeoDialog);
        }}
      >
        <Icon />
        {t(ACTION_LABELS[action.dialog])}
      </Button>,
    );
  });
  if (!tasks.length && !buttons.length) return null;
  return (
    <div className="space-y-2">
      {tasks.length ? (
        <ul className="divide-border divide-y rounded-lg border">{tasks}</ul>
      ) : null}
      {buttons.length ? (
        <div className="flex flex-wrap gap-2">{buttons}</div>
      ) : null}
      <SeoActionDialog
        action={inspectedAction}
        severity={
          inspectedAction ? overview.actionSeverity(inspectedAction) : null
        }
        model={model}
        onClose={() => setInspectedActionKey(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (jumpingToActionsRef.current) {
            jumpingToActionsRef.current = false;
            return;
          }
          const trigger = dialogTriggerRef.current;
          if (trigger?.isConnected) trigger.focus();
        }}
        onShowInActions={
          inspectedAction
            ? () => {
                const key = seoActionKey(inspectedAction);
                jumpingToActionsRef.current = true;
                setInspectedActionKey(null);
                model.highlightAction(key);
                model.setChatOpen(false);
              }
            : undefined
        }
      />
    </div>
  );
}

/** A question bubble: trailing high-contrast for your own question, calm neutral for a teammate's. */
export function SeoChatQuestion({
  text,
  mine = true,
}: {
  text: string;
  mine?: boolean;
}) {
  if (!mine) {
    return (
      <div
        className={cn(
          "border-border text-foreground relative w-fit max-w-full rounded-2xl border px-4 py-3 shadow-xs sm:rounded-ss-xs",
          TEAMMATE_BUBBLE_SURFACE,
        )}
      >
        <span
          aria-hidden
          className={cn(
            "border-border pointer-events-none absolute top-3.5 -left-1.5 hidden size-3 rotate-45 border-b border-l sm:block",
            TEAMMATE_BUBBLE_SURFACE,
          )}
        />
        <TurnQuestion text={text} mine={false} />
      </div>
    );
  }
  return (
    <div className="bg-secondary text-secondary-foreground relative w-fit max-w-full rounded-2xl rounded-ee-xs px-4 py-3 shadow-xs">
      <span
        aria-hidden
        className="bg-secondary pointer-events-none absolute -right-1 bottom-2 size-2.5 rotate-45 rounded-xs"
      />
      <TurnQuestion text={text} mine />
    </div>
  );
}

/** The agent at work: its face and one moving line inside an incoming bubble. */
export function SeoChatWorking() {
  const t = useTranslations("App.Seo");
  return (
    <div className="flex items-start gap-3.5 sm:pe-24">
      <SeoAgentOrb thinking className="mt-1 size-8" />
      <div className="bg-background border-border relative w-fit rounded-2xl rounded-ss-xs border px-5 py-3.5 shadow-xs">
        <span
          aria-hidden
          className="bg-background border-border pointer-events-none absolute top-3.5 -left-1.5 size-3 rotate-45 border-b border-l"
        />
        <p className="reasoning-text-shine text-sm">{t("chat.working")}</p>
      </div>
    </div>
  );
}

/** One exchange: your question on the right (or a teammate's on the left with their avatar), the agent's reply on the left. */
export function SeoChatTurn({
  turn,
  model,
  mine,
  onAskAgain,
  askAgainBusy = false,
}: {
  turn: SeoAuditChatTurn;
  model: SeoWorkspaceModel;
  /** The reader asked this question. */
  mine: boolean;
  /** Sends the question of a failed turn again, as a new turn. */
  onAskAgain?: () => void;
  /** A question is on its way: a second one waits. */
  askAgainBusy?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const running = turn.status === "running";
  // A personal chat stores no author: the reader's own turn is theirs.
  const authorName =
    turn.author?.name?.trim() || t(mine ? "chat.you" : "chat.member");
  const questionMeta = (
    <>
      {/* No page count when the scope names none: "0 pages" explains nothing. */}
      {turn.scope.pageIds.length > 0 ? (
        <>{t("chat.pages", { count: turn.scope.pageIds.length })} · </>
      ) : null}
      <SeoDate value={turn.createdAt} />
    </>
  );
  return (
    <article className="content-rise space-y-5">
      {mine ? (
        <div className="flex flex-col items-end gap-1.5 ps-10 sm:ps-24">
          {/* The name shows on the reader's own turns too: in a shared audit other members read this thread. */}
          <p className="text-muted-foreground px-1 text-xs font-medium">
            {authorName}
          </p>
          <SeoChatQuestion text={turn.question} mine />
          <p className="text-muted-foreground px-1 text-xs">{questionMeta}</p>
        </div>
      ) : (
        <div className="space-y-1.5 sm:pe-24">
          <p className="text-muted-foreground flex items-center gap-2 px-1 text-xs font-medium sm:ps-12">
            <MemberAvatar
              name={turn.author?.name}
              className="size-6 sm:hidden"
            />
            <span>{authorName}</span>
          </p>
          <div className="flex items-start gap-3.5">
            <MemberAvatar
              name={turn.author?.name}
              className="mt-1 hidden size-8 sm:flex"
            />
            <div className="min-w-0 space-y-1.5">
              <SeoChatQuestion text={turn.question} mine={false} />
              <p className="text-muted-foreground px-1 text-xs">
                {questionMeta}
              </p>
            </div>
          </div>
        </div>
      )}
      {running ? (
        <SeoChatWorking />
      ) : (
        <div className="space-y-1.5 sm:pe-24">
          <p className="text-muted-foreground flex items-center gap-2 px-1 text-xs font-medium sm:ps-12">
            <SeoAgentOrb interactive={false} className="size-5 sm:hidden" />
            <span>{t("planMessage.authorName")}</span>
          </p>
          <div className="flex items-start gap-3.5">
            <SeoAgentOrb className="mt-1 hidden size-8 sm:block" />
            <div className="bg-background border-border relative min-w-0 w-fit max-w-full space-y-3.5 rounded-2xl border px-5 py-4 shadow-xs sm:rounded-ss-xs">
              <span
                aria-hidden
                className="bg-background border-border pointer-events-none absolute top-3.5 -left-1.5 hidden size-3 rotate-45 border-b border-l sm:block"
              />
              {turn.status === "failed" ? (
                // No alert role: an old failed turn must not interrupt on load.
                // The composer announces a send that fails now.
                // The button carries the action, so the words only say what happened.
                <div className="space-y-2.5 pt-0.5">
                  <p className="text-destructive text-sm">{t("chat.failed")}</p>
                  {/* Only the one who asked: a re-ask in a shared chat would carry another name. */}
                  {mine && onAskAgain ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={askAgainBusy}
                      onClick={onAskAgain}
                    >
                      <RotateCw aria-hidden />
                      {t("chat.askAgain")}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <>
                  <SeoChatReply text={turn.response ?? ""} />
                  {turn.creditsCharged != null ? (
                    <p className="text-muted-foreground text-xs tabular-nums">
                      {t("chat.creditsCharged", {
                        credits: turn.creditsCharged,
                      })}
                    </p>
                  ) : null}
                  <ChatActions turn={turn} model={model} />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
