"use client";

import type { SendSeoAuditChatRequest } from "@sokosumi/core-client";
import { RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useSeoChatThreadScroll } from "@/hooks/effects/use-seo-chat-thread-scroll";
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
import { seoHasCompetitor } from "./seo-shared";
import { seoSummary } from "./seo-summary-model";
import { useSeoChat } from "./use-seo-chat";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const SEO_CHAT_SHEET_INPUT_ID = "seo-chat-question";
export const SEO_INLINE_CHAT_INPUT_ID = "seo-inline-chat-question";

type Chat = ReturnType<typeof useSeoChat>;

const threadId = (inputId: string) => `${inputId}-thread`;

/** The agent's face next to a title and one line of help. */
function SeoChatHeading({
  thinking = false,
  title,
  description,
}: {
  thinking?: boolean;
  title: React.ReactNode;
  description: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <SeoAgentOrb thinking={thinking} />
      <div className="min-w-0 space-y-0.5">
        {title}
        {description}
      </div>
    </div>
  );
}

/** The conversation and its composer, inside either the chat sheet or the inline Agent card. */
function SeoChatThread({
  model,
  chat,
  inputId,
  className,
  inline = false,
}: {
  model: SeoWorkspaceModel;
  chat: Chat;
  inputId: string;
  className?: string;
  /** Natural page flow inside the unified Strategy card rather than a bounded sheet viewport. */
  inline?: boolean;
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
  const follow = `${newest?.id}:${newest?.status}:${chat.pending !== null}`;
  useSeoChatThreadScroll(thread, follow, landed);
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
        // A failed turn has no answer to follow up on, and its question can be asked again.
        asked: [
          ...chat.turns
            .filter((turn) => turn.status !== "failed")
            .map((turn) => turn.question),
          ...(chat.pending ? [chat.pending] : []),
        ],
        textOf: (prompt) => t(`agent.prompts.${prompt}`),
      });
  const hasThreadItems =
    chat.history.isPending ||
    chat.history.isError ||
    chat.turns.length > 0 ||
    Boolean(chat.pending);
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {(!inline || hasThreadItems) && (
        <div
          ref={thread}
          id={threadId(inputId)}
          role="group"
          aria-label={t("chat.title")}
          // Focusable, so the keyboard can scroll a thread of plain text.
          tabIndex={inline ? undefined : 0}
          className={cn(
            "relative min-h-0 space-y-6",
            inline
              ? "space-y-4 pt-1 pb-2"
              : "app-scrollbar focus-visible:ring-ring flex-1 overflow-y-auto p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset",
          )}
        >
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
          {chat.turns.map((turn) => (
            <SeoChatTurn
              key={turn.id}
              turn={turn}
              model={model}
              mine={
                turn.author?.id === chat.viewerId ||
                (!turn.author && chat.sharing === "personal")
              }
            />
          ))}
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
      )}
      <div className={cn("shrink-0 space-y-2", inline ? "pt-1" : "px-4 pb-4")}>
        {chat.error ? (
          <p role="alert" className="text-destructive text-sm">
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
          compact={inline}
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
}: {
  model: SeoWorkspaceModel;
  plan?: SendSeoAuditChatRequest["plan"];
}) {
  const identity = useSeoChatIdentity(model);
  return <SeoInlineChatBody key={identity} model={model} plan={plan} />;
}

function SeoInlineChatBody({
  model,
  plan,
}: {
  model: SeoWorkspaceModel;
  plan?: SendSeoAuditChatRequest["plan"];
}) {
  const chat = useSeoChat(model, { enabled: true, defaultPlan: plan });
  return (
    <SeoChatThread
      model={model}
      chat={chat}
      inputId={SEO_INLINE_CHAT_INPUT_ID}
      inline
    />
  );
}

function SeoChatSheet({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const chat = useSeoChat(model);
  const { sending } = chat;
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
        // Skip refocusing the Ask button when closing to jump to a highlighted action on the Actions tab.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (model.highlightedAction) return;
          document.getElementById(SEO_ASK_BUTTON_ID)?.focus();
        }}
      >
        <SheetHeader className="shrink-0 border-b pe-12">
          <SeoChatHeading
            thinking={chat.busy}
            title={<SheetTitle>{t("chat.title")}</SheetTitle>}
            description={
              <SheetDescription>{t("chat.description")}</SheetDescription>
            }
          />
        </SheetHeader>
        <SeoChatThread
          model={model}
          chat={chat}
          inputId={SEO_CHAT_SHEET_INPUT_ID}
          className="flex-1"
        />
      </SheetContent>
    </Sheet>
  );
}
