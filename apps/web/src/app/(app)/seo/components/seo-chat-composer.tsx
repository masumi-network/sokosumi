"use client";

import { CornerDownRight, Lock, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  ROOM_COMPOSER_TEXTAREA_CLASSNAME,
  RoomMessageComposer,
} from "@/components/chat/room-message-composer";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { resolveComposerEnterAction } from "@/lib/utils/composer-wysiwyg-input-rules";
import { devicePrefersHover } from "@/lib/utils/device-prefers-hover";
import type { SeoChatPrompt } from "./seo-chat-prompts";
import { SEO_CHAT_QUESTION_LIMIT } from "./use-seo-chat";

/** An IME reports this key code for the Enter that confirms a composition. */
const IME_KEY_CODE = 229;

/** Questions inside or above the composer: a press puts the question in the field, to send or to change. */
function SeoPromptChips({
  prompts,
  onPick,
  hidden,
  outside = false,
  scrollable = false,
}: {
  prompts: readonly SeoChatPrompt[];
  onPick: (question: string) => void;
  /** The reader types: the chips fade out and their row closes; an empty field brings them back. */
  hidden: boolean;
  /** Placed above a compact inline composer card instead of inflating the input box itself. */
  outside?: boolean;
  /** Keep chips on a single horizontally scrollable row in narrow sheet panels. */
  scrollable?: boolean;
}) {
  const t = useTranslations("App.Seo");
  if (!prompts.length) return null;
  return (
    // The row closes from its full height to none: a grid row animates where a height cannot.
    <div
      inert={hidden}
      aria-hidden={hidden || undefined}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-[opacity]",
        hidden ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
      )}
    >
      {/* No padding on the clip: padding would keep a band open. The chips keep room for their ring and their
          phone hit band inside it. */}
      <div className="min-h-0 overflow-hidden">
        {/* A new set rises in, so the change after an answer is seen. */}
        <div
          key={prompts.join()}
          role="group"
          aria-label={t("chat.suggestions")}
          className={cn(
            "content-rise",
            !scrollable &&
              (outside ? "space-y-1.5 pb-1.5" : "space-y-1.5 px-4 pt-3 pb-1"),
          )}
        >
          {!scrollable ? (
            <p className="text-muted-foreground text-2xs px-0.5 font-medium">
              {t("chat.tryAsking")}
            </p>
          ) : null}
          <div
            className={cn(
              "flex gap-1.5",
              scrollable
                ? "app-scrollbar flex-nowrap overflow-x-auto pb-2 [scrollbar-width:none]"
                : "flex-wrap",
            )}
          >
            {prompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                // A quiet pill. On a phone an invisible band widens the hit area to 40px.
                className={cn(
                  "bg-card-background border-border hover:bg-card-background-hover hover:border-control-border text-foreground focus-visible:ring-ring press relative inline-flex min-h-7 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-start text-xs transition-colors outline-none focus-visible:ring-2 max-sm:min-h-8 max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-1 max-sm:before:content-['']",
                  scrollable ? "shrink-0 whitespace-nowrap" : "max-w-full",
                )}
                onClick={() => onPick(t(`agent.prompts.${prompt}`))}
              >
                <CornerDownRight
                  aria-hidden
                  className="text-muted-foreground size-3 shrink-0"
                />
                <span>{t(`agent.prompts.${prompt}`)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The question field with Send and the line that says who can read the chat. */
export function SeoChatComposer({
  inputId,
  value,
  onChange,
  onSend,
  busy = false,
  sharing,
  prompts = [],
  compact = false,
  scrollableChips = false,
}: {
  inputId: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  busy?: boolean;
  sharing: "organization" | "personal";
  /** Shown in the card while the field is empty. */
  prompts?: readonly SeoChatPrompt[];
  /** Compact layout: keeps suggested questions outside the input card and tightens editor height. */
  compact?: boolean;
  /** Keep suggested prompt chips on one horizontally scrollable row (used in the floating sheet). */
  scrollableChips?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const Sharing = sharing === "organization" ? Users : Lock;
  const pickPrompt = (question: string) => {
    const field = document.getElementById(inputId);
    if (!(field instanceof HTMLTextAreaElement)) return;
    onChange(question);
    // Focus inside the tap, so a phone opens its keyboard; the pressed chip goes with the empty field.
    field.focus();
    // The reader can change the question before sending it: the caret waits at its end, once the value is in.
    requestAnimationFrame(() =>
      field.setSelectionRange(question.length, question.length),
    );
  };
  const chips = (
    <SeoPromptChips
      hidden={Boolean(value)}
      prompts={prompts}
      onPick={pickPrompt}
      outside={compact}
      scrollable={scrollableChips}
    />
  );
  return (
    <>
      <RoomMessageComposer
        withOuterPadding={false}
        withSafeAreaPadding={false}
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
        attachments={[]}
        onRemoveAttachment={() => {}}
        removeAttachmentLabel={(name) => name}
        aboveCard={compact ? chips : undefined}
        aboveEditor={compact ? undefined : chips}
        isSending={busy}
        sendDisabled={!value.trim()}
        sendAriaLabel={t("chat.send")}
        // Send keeps the app composer's filled style in every chat, next to
        // this page's own primary button.
        toolbarStart={
          // Who can read the chat sits next to Send, where it matters.
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Sharing className="size-3.5 shrink-0" />
              <span className="min-w-0">
                {t(
                  sharing === "organization"
                    ? "chat.sharedShort"
                    : "chat.privateShort",
                )}
              </span>
            </span>
            {compact ? (
              <span className="text-muted-foreground">
                {"· "}
                {t("chat.usagePricing")}
              </span>
            ) : null}
          </span>
        }
      >
        <Textarea
          id={inputId}
          aria-label={t("chat.question")}
          aria-describedby={`${inputId}-sharing`}
          placeholder={t("chat.placeholder")}
          className={cn(
            ROOM_COMPOSER_TEXTAREA_CLASSNAME,
            compact && "min-h-10 py-2.5 md:py-2.5",
          )}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.altKey ||
              event.nativeEvent.isComposing ||
              // Safari ends the composition before this event.
              event.keyCode === IME_KEY_CODE
            )
              return;
            // The app's composer rule: Enter sends, a modifier or a touch
            // keyboard starts a new line.
            const action = resolveComposerEnterAction({
              shiftKey: event.shiftKey,
              metaKey: event.metaKey,
              ctrlKey: event.ctrlKey,
              isSuggestionKeyboardActive: false,
              isTouchDevice: !devicePrefersHover(),
            });
            if (action === "submit") {
              event.preventDefault();
              onSend();
            } else if (event.metaKey || event.ctrlKey) {
              // A text field starts no line on Ctrl or Cmd+Enter by itself.
              event.preventDefault();
              const field = event.currentTarget;
              const { selectionStart, selectionEnd, value: text } = field;
              // The field's own limit does not cover an edit made here.
              if (
                text.length - (selectionEnd - selectionStart) >=
                SEO_CHAT_QUESTION_LIMIT
              )
                return;
              field.setRangeText("\n", selectionStart, selectionEnd, "end");
              // React keeps its own record of the field's value. The input
              // event brings that record in step, so the next edit counts.
              field.dispatchEvent(new Event("input", { bubbles: true }));
              onChange(field.value);
            }
          }}
          maxLength={SEO_CHAT_QUESTION_LIMIT}
          rows={1}
          required
        />
      </RoomMessageComposer>
      {!compact ? (
        <p className="text-muted-foreground pb-2 text-xs">
          {t("chat.usagePricing")}
        </p>
      ) : null}
      {/* Hidden text still describes the field, and is not read a second time. */}
      <p id={`${inputId}-sharing`} hidden>
        {t(sharing === "organization" ? "chat.shared" : "chat.private")}
      </p>
    </>
  );
}
