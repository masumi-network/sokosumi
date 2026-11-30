"use client";

import type { SeoAuditChatTurn } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  ClipboardPlus,
  PencilLine,
  Play,
  Plus,
  Settings2,
} from "lucide-react";
import { useReducedMotion } from "motion/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { AssistantOrb } from "@/components/aurora-orb";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SeoChatReply } from "./seo-chat-reply";
import { SeoConnectionButton } from "./seo-connection-button";
import {
  canDraftSeoAction,
  useSeasonalClock,
} from "./seo-seasonal-ideas-model";
import { SeoDate } from "./seo-shared";
import type { SeoDialog, SeoWorkspaceModel } from "./use-seo-workspace";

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

/** The SEO agent's face. It moves only while the agent works or greets. */
export function SeoAgentOrb({
  live = false,
  thinking = false,
  className,
}: {
  live?: boolean;
  thinking?: boolean;
  className?: string;
}) {
  // The orb's own loop does not read the motion setting, so it stays still here.
  const still = useReducedMotion();
  return (
    <AssistantOrb
      seed={SEO_AGENT_SEED}
      size={ORB_DRAW_PX}
      animate={(live || thinking) && !still}
      expression={thinking ? "thinking" : live ? "happy" : null}
      className={cn(
        "ring-border size-8 shrink-0 rounded-full ring-1",
        className,
      )}
    />
  );
}

/** A question longer than this folds to three lines until the reader opens it. */
const QUESTION_PREVIEW_CHARS = 200;

function TurnQuestion({ text }: { text: string }) {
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
          className="h-auto px-0 py-1 text-xs"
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
      // One list row per task: the title as text and one small button, not a long button per title.
      // A reader who cannot edit still sees the fix the reply points to, without the button.
      tasks.push(
        <li
          key={`${action.actionId}:${index}`}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2"
        >
          <span className="min-w-48 flex-1 text-sm break-words">
            {current.title}
          </span>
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
          // While a check runs the form does not open: the chat stays, beside the notice.
          if (action.dialog === "analysis" && model.checkInFlight()) return;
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
    </div>
  );
}

/** A question, on the trailing side. Also drawn for a question still in flight. */
export function SeoChatQuestion({ text }: { text: string }) {
  return (
    <div className="bg-quinary max-w-[85%] rounded-lg px-3 py-2">
      <TurnQuestion text={text} />
    </div>
  );
}

/** The agent at work: its face and one moving line. */
export function SeoChatWorking() {
  const t = useTranslations("App.Seo");
  return (
    <div className="flex items-start gap-3">
      <SeoAgentOrb thinking className="mx-1 size-6" />
      <p className="reasoning-text-shine pt-0.5 text-sm">{t("chat.working")}</p>
    </div>
  );
}

/** One exchange: the question on the right, the agent's reply on the left. */
export function SeoChatTurn({
  turn,
  model,
  mine,
}: {
  turn: SeoAuditChatTurn;
  model: SeoWorkspaceModel;
  /** The reader asked this question. */
  mine: boolean;
}) {
  const t = useTranslations("App.Seo");
  const running = turn.status === "running";
  return (
    <article className="content-rise space-y-3">
      <div className="flex flex-col items-end gap-1">
        <p className={cn("text-xs font-medium", mine && "sr-only")}>
          {mine ? t("chat.you") : turn.author?.name || t("chat.member")}
        </p>
        <SeoChatQuestion text={turn.question} />
        <p className="text-muted-foreground text-xs">
          {/* No page count when the scope names none: "0 pages" explains nothing. */}
          {turn.scope.pageIds.length > 0 ? (
            <>{t("chat.pages", { count: turn.scope.pageIds.length })} · </>
          ) : null}
          <SeoDate value={turn.createdAt} />
        </p>
      </div>
      {running ? (
        <SeoChatWorking />
      ) : (
        <div className="flex items-start gap-3">
          <SeoAgentOrb className="mx-1 size-6" />
          <div className="min-w-0 flex-1 space-y-3">
            {turn.status === "failed" ? (
              // No alert role: an old failed turn must not interrupt on load.
              // The composer announces a send that fails now.
              <p className="text-destructive pt-0.5 text-sm">
                {t("chat.failed")}
              </p>
            ) : (
              <>
                <SeoChatReply text={turn.response ?? ""} />
                {turn.creditsCharged != null ? (
                  <p className="text-muted-foreground text-xs">
                    {t("chat.creditsCharged", { credits: turn.creditsCharged })}
                  </p>
                ) : null}
                <ChatActions turn={turn} model={model} />
              </>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
