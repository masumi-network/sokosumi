"use client";

import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { askedText, type ChatTurn } from "@/lib/soko-bot/chat-state";
import { cn } from "@/lib/utils";

import { TurnRows } from "../chat/message-row";
import { isActiveTurn, turnKind } from "../chat/timeline";

const PAGE_SIZE = 8;

function statusDotClass(turn: ChatTurn): string {
  if (isActiveTurn(turn)) return "bg-status-working animate-pulse";
  if (turn.status === "FAILED") return "bg-semantic-destructive";
  if (turn.status === "CANCELLED") return "bg-tertiary";
  if (turn.decisions.some((d) => d.status === "PENDING"))
    return "bg-foreground";
  return "bg-tertiary";
}

type Translate = ReturnType<typeof useTranslations<"App.SokoBot.Console">>;

/**
 * What the run was. A chat turn shows what the person asked; every other
 * source carries the bot's own instructions in `userMessage`, which never
 * shows, so it reads as its kind or schedule name instead.
 */
function runTitle(turn: ChatTurn, t: Translate, asked: string): string {
  switch (turn.source) {
    case "CHAT":
      return asked.replace(/\s+/g, " ").trim();
    case "SCHEDULE":
      return turn.schedule?.name ?? t("Activity.scheduled");
    case "INGEST":
      return t("Activity.mailCheck");
    case "EVENT":
      return t("Activity.event");
    case "ADMIN_RETRY":
      return t("Activity.retry");
    default:
      return t("Activity.other");
  }
}

function runOutcome(turn: ChatTurn, t: Translate): string {
  if (isActiveTurn(turn)) return t("Activity.outcome.running");
  if (turn.status === "FAILED") return t("Activity.outcome.failed");
  if (turn.status === "CANCELLED") return t("Activity.outcome.cancelled");
  return t("Activity.outcome.done");
}

/**
 * One turn folded to a row: what the run was and how it ended, what waits for
 * approval, how it was routed, by whom and where, and when. A long name wraps
 * the outcome and approval mark onto further lines. Opens to the full
 * transcript with approvals, delegated work, and the explain view.
 */
function ActivityRow({
  turn,
  defaultOpen,
  highlighted,
  userImageUrl,
  userName,
  onDecisionResolved,
}: {
  turn: ChatTurn;
  defaultOpen: boolean;
  highlighted: boolean;
  userImageUrl: string | null;
  userName: string | null;
  onDecisionResolved: () => void;
}) {
  const t = useTranslations("App.SokoBot.Chat");
  const tConsole = useTranslations("App.SokoBot.Console");
  const tRoute = useTranslations("Components.SokoBot.Route");
  const format = useFormatter();
  const [open, setOpen] = useState(defaultOpen);
  const kind = turnKind(turn);
  const waiting = turn.decisions.filter((d) => d.status === "PENDING").length;
  const when = format.relativeTime(new Date(turn.createdAt), new Date());

  return (
    <li id={`turn-${turn.id}`} className={cn(highlighted && "bg-muted")}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="press hover:bg-accent flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "text-muted-foreground size-3.5 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", statusDotClass(turn))}
        />
        {/* Only the name ellipsizes. The outcome and approval mark sit
            outside it and wrap under a long name; each can break across
            lines itself, for a long translation, a 320px screen or larger
            text. The leading space keeps "name · outcome" in the button's
            name; the browser drops it at a line start. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-sm">
          <span className="text-foreground max-w-full truncate">
            {runTitle(turn, tConsole, askedText(turn, t("askedChanged")))}
          </span>
          <span className="text-muted-foreground max-w-full wrap-anywhere">
            {" · "}
            {runOutcome(turn, tConsole)}
          </span>
          {waiting > 0 ? (
            // Viewer-neutral: a shared bot's member may not be allowed to answer.
            <Badge className="max-w-full whitespace-normal wrap-anywhere">
              {tConsole("Activity.waiting", { count: waiting })}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground hidden shrink-0 items-center gap-2 text-xs sm:flex">
          {turn.route ? <span>{tRoute(turn.route)}</span> : null}
          {kind === "scheduled" ? <span>{t("kind.scheduled")}</span> : null}
          {turn.requestedBy ? (
            <span>
              {t("kind.askedBy", {
                name: turn.requestedBy.name ?? t("kind.teammate"),
              })}
            </span>
          ) : null}
          {turn.chatRoom && turn.chatRoom.kind !== "direct" ? (
            <span>{t("kind.inRoom", { room: turn.chatRoom.name ?? "" })}</span>
          ) : null}
        </span>
        <time
          dateTime={turn.createdAt}
          suppressHydrationWarning
          className="text-muted-foreground shrink-0 text-xs tabular-nums"
        >
          {when}
        </time>
      </button>
      {open ? (
        <div className="border-border border-t pt-1 pb-2">
          <TurnRows
            turn={turn}
            userImageUrl={userImageUrl}
            userName={userName}
            onDecisionResolved={onDecisionResolved}
          />
        </div>
      ) : null}
    </li>
  );
}

export function ActivityList({
  turns,
  focusTurnId,
  userImageUrl,
  userName,
  onDecisionResolved,
}: {
  turns: ChatTurn[];
  focusTurnId: string | null;
  userImageUrl: string | null;
  userName: string | null;
  onDecisionResolved: () => void;
}) {
  const t = useTranslations("App.SokoBot.Console");
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? turns : turns.slice(0, PAGE_SIZE);
  const hidden = turns.length - visible.length;

  return (
    <div className="-mx-4 -my-4">
      <ol className="divide-y">
        {visible.map((turn) => (
          <ActivityRow
            key={turn.id}
            turn={turn}
            defaultOpen={isActiveTurn(turn) || focusTurnId === turn.id}
            highlighted={focusTurnId === turn.id}
            userImageUrl={userImageUrl}
            userName={userName}
            onDecisionResolved={onDecisionResolved}
          />
        ))}
      </ol>
      {hidden > 0 ? (
        <div className="border-t px-4 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowAll(true)}
          >
            {t("showMore", { count: hidden })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
