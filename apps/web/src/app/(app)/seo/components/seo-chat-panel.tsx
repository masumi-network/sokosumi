"use client";

import type { SendSeoAuditChatRequest } from "@sokosumi/core-client";
import { RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useFillScrollParent } from "@/hooks/effects/use-fill-scroll-parent";
import {
  SEO_CHAT_LAST_TURN_SELECTOR,
  useSeoChatThreadScroll,
} from "@/hooks/effects/use-seo-chat-thread-scroll";
import { useSession } from "@/lib/auth/auth.client";
import { cn } from "@/lib/utils";
import { devicePrefersHover } from "@/lib/utils/device-prefers-hover";
import { SEO_ASK_BUTTON_ID } from "./seo-ask-button";
import { SeoChatComposer } from "./seo-chat-composer";
import { seoChatSuggestions } from "./seo-chat-prompts";
import {
  SeoAgentOrb,
  SeoChatQuestion,
  SeoChatTurn,
  SeoChatWorking,
} from "./seo-chat-turn";
import { seoOverviewModel } from "./seo-overview-model";
import {
  SeoAuditFavicon,
  SeoPlanBriefBubble,
  useSeoPlanChatTitle,
} from "./seo-plan-brief-bubble";
import {
  type SeoPlanLeverSummary,
  seoPlanMessage,
  seoPreviousPlanReport,
} from "./seo-plan-message-model";
import { seoHasCompetitor, seoSiteUrl } from "./seo-shared";
import { seoSummary } from "./seo-summary-model";
import { useSelectedSeoPlan } from "./use-selected-seo-plan";
import { useSeoChat } from "./use-seo-chat";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const SEO_CHAT_SHEET_INPUT_ID = "seo-chat-question";
export const SEO_INLINE_CHAT_INPUT_ID = "seo-inline-chat-question";
/** 24rem, the window's `min-h-96`. */
const SEO_INLINE_CHAT_MIN_HEIGHT_PX = 384;
/** Of the screen: the page shows above and below, so the wheel can still scroll it. */
const SEO_INLINE_CHAT_SCREEN_SHARE = 0.8;

type Chat = ReturnType<typeof useSeoChat>;

const threadId = (inputId: string) => `${inputId}-thread`;

/** The audit's site favicon (or animated agent orb while replying) next to a title and one line of help. */
function SeoChatHeading({
  thinking = false,
  siteUrl,
  title,
  description,
}: {
  thinking?: boolean;
  siteUrl?: string | null;
  title: React.ReactNode;
  description: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      {siteUrl && !thinking ? (
        <SeoAuditFavicon siteUrl={siteUrl} alt="" />
      ) : (
        <SeoAgentOrb thinking={thinking} quipPlacement="bottom" />
      )}
      <div className="min-w-0 space-y-0.5">
        {title}
        {description}
      </div>
    </div>
  );
}

/** An agent message of the thread that is not a chat turn, such as a report's Strategy brief. */
export type SeoChatThreadMessage = {
  key: string;
  /** When it was made. Without a time it stands before every turn. */
  at?: Date;
  node: ReactNode;
  /** The report the page is about: the thread opens at it when it is not the newest. */
  selected?: boolean;
};

type SeoChatTimelineItem =
  | { key: string; at: number; turn: Chat["turns"][number]; node?: never }
  | { key: string; at: number; turn?: never; node: ReactNode };

/** Turns and agent messages in time order; a message made at the same moment as a question stands before it. */
function seoChatTimeline(
  turns: Chat["turns"],
  messages: SeoChatThreadMessage[],
): SeoChatTimelineItem[] {
  const time = (at: Date | undefined) => {
    const value = at ? new Date(at).getTime() : Number.NaN;
    return Number.isNaN(value) ? Number.NEGATIVE_INFINITY : value;
  };
  const items: SeoChatTimelineItem[] = [
    ...messages.map((message) => ({
      key: message.key,
      at: time(message.at),
      node: message.node,
    })),
    ...turns.map((turn) => ({ key: turn.id, at: time(turn.createdAt), turn })),
  ];
  // Stable: turns keep their order, and a message before a turn of the same time.
  return items.sort((a, b) => a.at - b.at);
}

/** The conversation and its composer, inside either the chat sheet or the inline Agent card. */
function SeoChatThread({
  model,
  chat,
  inputId,
  className,
  inline = false,
  hasPlan = false,
  messages = [],
  footer,
}: {
  model: SeoWorkspaceModel;
  chat: Chat;
  inputId: string;
  className?: string;
  /** Inside the unified Strategy card rather than the floating sheet: a bounded window of its own. */
  inline?: boolean;
  /** True when a Strategy brief is already shown, omitting redundant "What should I do first?" starter. */
  hasPlan?: boolean;
  /** Agent messages, such as a report's Strategy brief, placed among the turns by when they were made. */
  messages?: SeoChatThreadMessage[];
  /** What the agent is doing now, such as a running check: after every message. */
  footer?: ReactNode;
}) {
  const t = useTranslations("App.Seo");
  // A new question stays in view: the thread follows its end. A reply to a
  // question sent from here starts at that question, so a long answer is read
  // from its first line.
  const thread = useRef<HTMLDivElement>(null);
  const newest = chat.turns.at(-1);
  const sent = chat.turns.find((turn) => turn.id === chat.sentId);
  const landed =
    Boolean(newest) && newest === sent && newest?.status !== "running";
  // The thread reads in time order: a report made after a question is a new
  // message below it, and older reports scroll out above.
  const timeline = seoChatTimeline(chat.turns, messages);
  const last = timeline.at(-1);
  const selectedMessage = messages.find((message) => message.selected);
  // A question in flight follows the end. A reply that lands opens at its
  // question, a picked older report at that report, and a report that is the
  // newest message at its start.
  const inFlight = chat.pending !== null || newest?.status === "running";
  const anchor =
    selectedMessage &&
    selectedMessage.key !== timeline.findLast((item) => !item.turn)?.key
      ? selectedMessage.key
      : last && !last.turn
        ? last.key
        : null;
  // A report picked, or a newer report shown, after a reply landed wins over
  // that reply: remember which reply was in view when the report changed.
  // Starts with no reply, so a thread that mounts after a reply landed opens at it.
  const [shownReport, setShownReport] = useState<{
    key: string | undefined;
    sentId: string | null;
  }>({ key: selectedMessage?.key, sentId: null });
  if (shownReport.key !== selectedMessage?.key) {
    setShownReport({ key: selectedMessage?.key, sentId: chat.sentId });
  }
  const replyFirst =
    landed && shownReport.sentId !== chat.sentId && Boolean(last?.turn);
  const startAt = inFlight
    ? null
    : replyFirst
      ? SEO_CHAT_LAST_TURN_SELECTOR
      : anchor
        ? `[data-seo-thread-message="${anchor}"]`
        : null;
  const follow = `${last?.key}:${newest?.status}:${chat.pending !== null}:${selectedMessage?.key}`;
  const hasConversation =
    timeline.length > 0 || Boolean(chat.pending) || Boolean(footer);
  useSeoChatThreadScroll(thread, follow, startAt, hasConversation);
  // Spoken, and short: the question this panel sent is out, its reply has
  // landed, or its turn failed after the send. Old turns stay quiet, and a
  // send that fails speaks through the composer's alert.
  const announcement =
    chat.pending || sent?.status === "running"
      ? t("chat.asked")
      : sent?.status === "completed"
        ? t("chat.replied")
        : sent?.status === "failed" && !chat.error
          ? t("chat.failed")
          : "";
  // The keywords tile says "0 of N": the first example asks about that result.
  const unranked = seoSummary(model.data).keywords?.found === 0;
  // The suggestions follow the thread: what was asked last, and what was not asked yet.
  const prompts = chat.history.isPending
    ? []
    : seoChatSuggestions({
        competitors: seoHasCompetitor(model.data),
        searches: Boolean(model.data.searchQueries?.rows.length),
        unranked,
        hasPlan,
        // A failed turn has no answer to follow up on, and its question can be asked again.
        asked: [
          ...chat.turns
            .filter((turn) => turn.status !== "failed")
            .map((turn) => turn.question),
          ...(chat.pending ? [chat.pending] : []),
        ],
        textOf: (prompt) => t(`agent.prompts.${prompt}`),
      });
  const turn = (item: Chat["turns"][number]) => (
    <SeoChatTurn
      key={item.id}
      turn={item}
      model={model}
      mine={
        item.author?.id === chat.viewerId ||
        (!item.author && chat.sharing === "personal")
      }
      onAskAgain={() => void chat.send(item.question)}
      askAgainBusy={chat.busy}
    />
  );
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <div
        ref={thread}
        id={threadId(inputId)}
        role="group"
        aria-label={t("chat.title")}
        // Focusable, so the keyboard can scroll a thread of plain text.
        tabIndex={0}
        className={cn(
          "app-scrollbar focus-visible:ring-ring relative min-h-0 flex-1 space-y-6 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset",
          inline ? "px-3 py-4 sm:px-5" : "p-4",
        )}
      >
        {timeline.map((item) =>
          item.turn ? (
            turn(item.turn)
          ) : (
            <div
              key={item.key}
              data-seo-thread-message={item.key}
              className="space-y-5"
            >
              {item.node}
            </div>
          ),
        )}
        {chat.history.isPending ? (
          <div role="status" className="space-y-4">
            <span className="sr-only">{t("chat.loadingHistory")}</span>
            {/* A question on the trailing side, a reply past the agent's face. */}
            <Skeleton className="ms-auto h-9 w-2/3 rounded-lg" />
            <Skeleton className="ms-11 h-16 rounded-lg" />
          </div>
        ) : chat.history.isError ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>{t("chat.loadFailed")}</p>
            <Button
              variant="outline"
              size="sm"
              loading={chat.history.isFetching}
              onClick={() => {
                void chat.history.refetch();
              }}
            >
              <RotateCw />
              {t("retry")}
            </Button>
          </div>
        ) : null}
        {footer}
        {chat.pending ? (
          // The question shows at once, before Core has answered.
          <div className="content-rise space-y-4">
            <div className="flex flex-col items-end ps-10 sm:ps-24">
              <SeoChatQuestion text={chat.pending} />
            </div>
            <SeoChatWorking />
          </div>
        ) : null}
      </div>
      <div
        className={cn(
          "border-border shrink-0 space-y-2 border-t pt-3 pb-3",
          inline ? "px-3 sm:px-5" : "px-4",
        )}
      >
        {chat.error ? (
          <p
            id={`${inputId}-error`}
            role="alert"
            className="text-destructive text-sm"
          >
            {chat.error}
          </p>
        ) : null}
        <SeoChatComposer
          inputId={inputId}
          value={chat.question}
          onChange={chat.setQuestion}
          onSend={() => {
            void chat.send();
          }}
          busy={chat.busy}
          sharing={chat.sharing}
          prompts={prompts}
          scrollableChips={!inline}
          errorId={chat.error ? `${inputId}-error` : undefined}
          invalid={Boolean(chat.error)}
        />
      </div>
    </div>
  );
}

/** Keyed by viewer and Audit so a changed account never shows a stale conversation. */
export function useSeoChatIdentity(model: SeoWorkspaceModel) {
  const { data: session } = useSession();
  return JSON.stringify([
    session?.session.activeOrganizationId,
    session?.user.id,
    model.data.auditId,
  ]);
}

export function SeoChatPanel({ model }: { model: SeoWorkspaceModel }) {
  const identity = useSeoChatIdentity(model);
  return <SeoChatSheet key={identity} model={model} />;
}

/**
 * Inline continuation of the shared SEO agent conversation directly inside the unified Strategy card.
 * Shares the exact same React Query history cache and composer with the floating sheet used on other tabs.
 */
export function SeoInlineChat({
  model,
  plan,
  messages,
  footer,
}: {
  model: SeoWorkspaceModel;
  plan?: SendSeoAuditChatRequest["plan"];
  /** The reports' Strategy briefs, messages of the thread. */
  messages?: SeoChatThreadMessage[];
  footer?: ReactNode;
}) {
  const identity = useSeoChatIdentity(model);
  return (
    <SeoInlineChatBody
      key={identity}
      model={model}
      plan={plan}
      messages={messages}
      footer={footer}
    />
  );
}

function SeoInlineChatBody({
  model,
  plan,
  messages,
  footer,
}: {
  model: SeoWorkspaceModel;
  plan?: SendSeoAuditChatRequest["plan"];
  messages?: SeoChatThreadMessage[];
  footer?: ReactNode;
}) {
  const chat = useSeoChat(model, { enabled: true, defaultPlan: plan });
  // A chat window most of a screen tall: older messages scroll out above, the
  // composer stays in view. Narrower than the card, so the wheel over its
  // sides scrolls the page, not the thread.
  const box = useRef<HTMLDivElement>(null);
  useFillScrollParent(
    box,
    SEO_INLINE_CHAT_MIN_HEIGHT_PX,
    SEO_INLINE_CHAT_SCREEN_SHARE,
  );
  return (
    // A surface of its own, like the chat sheet: the page around it stays the card's grey.
    <div
      ref={box}
      className="bg-background border-border mx-auto flex min-h-96 w-full max-w-3xl flex-col overflow-hidden rounded-2xl border shadow-xs"
    >
      <SeoChatThread
        model={model}
        chat={chat}
        inputId={SEO_INLINE_CHAT_INPUT_ID}
        inline
        hasPlan
        messages={messages}
        footer={footer}
        className="flex-1"
      />
    </div>
  );
}

function SeoChatSheet({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const selected = useSelectedSeoPlan(model);
  const overview = seoOverviewModel(model.data);
  const planMessage = selected.report
    ? seoPlanMessage(model.data, selected.report, overview.actionSeverity)
    : null;
  const planChatContext =
    selected.report && selected.report.auditPlanChatAvailable !== false
      ? {
          observationId: selected.report.id,
          audience: selected.report.auditPlanAudience ?? ("public" as const),
        }
      : undefined;
  const chat = useSeoChat(model, { defaultPlan: planChatContext });
  const { sending } = chat;
  const { title: chatTitle, subjectName } = useSeoPlanChatTitle(
    model,
    selected.report,
  );

  const sheetTitleRef = useRef<HTMLHeadingElement>(null);
  const skipCloseFocusRef = useRef(false);

  const focusSheetComposer = () => {
    requestAnimationFrame(() => {
      const field = document.getElementById(SEO_CHAT_SHEET_INPUT_ID);
      if (field instanceof HTMLTextAreaElement) field.focus();
    });
  };

  const askQuestionInSheet =
    model.data.auditId &&
    planChatContext &&
    selected.report?.auditPlanAudience !== "task"
      ? (question: string) => {
          model.openChat(question, planChatContext, { openSheet: false });
          focusSheetComposer();
        }
      : undefined;

  const askLeverInSheet =
    model.data.auditId && planChatContext
      ? (lever: SeoPlanLeverSummary) => {
          const leverName = t(`planMessage.levers.${lever.lever}`);
          const draft =
            selected.report?.auditPlanAudience === "task"
              ? t("planMessage.discuss")
              : lever.status === "in_plan"
                ? t("planMessage.posture.askActiveLeverDraft", {
                    lever: leverName,
                  })
                : t("planMessage.posture.askLeverDraft", {
                    lever: leverName,
                  });
          model.openChat(draft, planChatContext, { openSheet: false });
          focusSheetComposer();
        }
      : undefined;

  return (
    <Sheet
      open={model.chatOpen}
      onOpenChange={(open) => {
        if (!open && !chat.question.trim() && !sending)
          model.setChatDraft(null);
        model.setChatOpen(open);
      }}
    >
      <SheetContent
        // The sheet leaves the workspace, so it repeats its 40px phone buttons.
        className="w-full gap-0 sm:max-w-xl max-sm:[&_[data-slot=button]]:min-h-10 max-sm:[&_[data-slot=dropdown-menu-trigger]]:min-h-10"
        // The question field, not the first link of the oldest turn. On a
        // touch screen the field would open a keyboard over the thread.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document
            .getElementById(
              devicePrefersHover()
                ? SEO_CHAT_SHEET_INPUT_ID
                : threadId(SEO_CHAT_SHEET_INPUT_ID),
            )
            ?.focus();
        }}
        // The sheet has no trigger of its own: without this the focus falls to the page start.
        // Skip refocusing the Ask button when closing to jump to a highlighted action or another tab.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (skipCloseFocusRef.current || model.highlightedAction) {
            skipCloseFocusRef.current = false;
            return;
          }
          document.getElementById(SEO_ASK_BUTTON_ID)?.focus();
        }}
      >
        <SheetHeader className="shrink-0 border-b px-4 py-3 pe-12">
          <SeoChatHeading
            thinking={chat.busy}
            siteUrl={seoSiteUrl(model.data)}
            title={
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                <SheetTitle className="shrink-0 text-sm font-semibold">
                  {t("chat.title")}
                </SheetTitle>
                {subjectName ? (
                  <span className="text-muted-foreground min-w-0 text-xs break-words">
                    · {chatTitle}
                  </span>
                ) : null}
              </div>
            }
            description={
              <SheetDescription className="text-xs">
                {t("chat.description")}
              </SheetDescription>
            }
          />
        </SheetHeader>
        <SeoChatThread
          model={model}
          chat={chat}
          inputId={SEO_CHAT_SHEET_INPUT_ID}
          className="flex-1"
          hasPlan={Boolean(planMessage)}
          messages={
            planMessage
              ? [
                  {
                    key: selected.report?.id ?? "default",
                    at: selected.report?.observedAt,
                    node: (
                      <SeoPlanBriefBubble
                        key={selected.report?.id ?? "default"}
                        model={model}
                        message={planMessage}
                        previousReport={seoPreviousPlanReport(
                          selected.reports,
                          selected.report,
                        )}
                        titleRef={sheetTitleRef}
                        compact
                        inSheet
                        onAskQuestion={askQuestionInSheet}
                        onAskLever={askLeverInSheet}
                        onNavigateToActions={() => {
                          skipCloseFocusRef.current = true;
                          model.setChatOpen(false);
                        }}
                      />
                    ),
                  },
                ]
              : []
          }
        />
      </SheetContent>
    </Sheet>
  );
}
