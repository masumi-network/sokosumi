"use client";

import type {
  ChatMessageSignal,
  ChatRoomMessage,
  ChatSignalRoutingSuggestion,
  ChatSignalTag,
} from "@sokosumi/core-client";
import {
  chatMessageTextWithNames,
  chatRoomQuotePromptLine,
} from "@sokosumi/utils";
import {
  AlertTriangle,
  Ban,
  Bug,
  CalendarClock,
  CircleHelp,
  Flame,
  Gavel,
  ListChecks,
  Loader2,
  Megaphone,
  MessageSquareText,
  Tags,
  X,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import {
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import {
  correctChatSignalTagAction,
  setChatSignalLoopAction,
  suggestChatCoworkersAction,
} from "@/app/chat/signal-actions";
import { CHAT_DECISIONS_PATH } from "@/app/chat/utils/chat-route-base";
import { useOptionalNewTaskWizard } from "@/app/components/new-task-wizard-provider";
import {
  type ChatSignalChip,
  chatMessageSenderName,
  chipTags,
  signalChips,
  type TagConfidence,
  tagEditorRows,
} from "@/components/chat/signals/signal-chips";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { POPOVER_ROW_CLASS } from "@/components/ui/popover-row-classes";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";

const CHIP_ICONS: Record<ChatSignalChip, typeof Gavel> = {
  needsYou: CircleHelp,
  escalation: AlertTriangle,
  urgent: Flame,
  blocker: Ban,
  decisionMade: Gavel,
  announcement: Megaphone,
  needsDecision: CircleHelp,
  commitment: CalendarClock,
  workRequest: ListChecks,
  bug: Bug,
  review: MessageSquareText,
  question: CircleHelp,
  fyi: CircleHelp,
  chitChat: CircleHelp,
};

/** Only these two draw in colour: one is the reader, one is a customer. */
function chipTone(chip: ChatSignalChip): string {
  if (chip === "needsYou") return "bg-quinary text-foreground";
  if (chip === "escalation" || chip === "urgent")
    return "bg-muted text-destructive";
  return "bg-muted text-muted-foreground";
}

/** A chip's name; a dated commitment carries its day. */
function signalChipLabel(
  chip: ChatSignalChip,
  signal: Pick<ChatMessageSignal, "commitmentDueAt">,
  t: ReturnType<typeof useTranslations<"App.Channels.Signals">>,
  format: ReturnType<typeof useFormatter>,
): string {
  if (chip !== "commitment" || !signal.commitmentDueAt) {
    return t(`Chips.${chip}`);
  }
  return t("Chips.commitmentDue", {
    date: format.dateTime(signal.commitmentDueAt, {
      weekday: "short",
      day: "numeric",
      month: "short",
    }),
  });
}

interface MessageSignalBarProps {
  message: ChatRoomMessage;
  currentUserId?: string;
  /** The room's people, so a task description reads mentions as names. */
  usersById?: ReadonlyMap<string, { name: string }>;
  /**
   * `row` (default): a line of its own under the message. `nameLine`: after
   * the time on the sender's line, so the message keeps its height when the
   * tags land; a phone shows the first chip and folds the rest behind a count.
   */
  placement?: "row" | "nameLine";
}

/**
 * What Jev read in a message, under it: a few calm chips, and the one or two
 * things a reader can do about it (make a Task of a commitment, hand a work
 * request to a Coworker). A guide, not a verdict: one click on a chip's `×`
 * removes it, and the tag button edits every tag. Corrections apply for
 * every reader. On a touch screen the whole chip is the target: a tap opens
 * its actions in a sheet, so a stray tap never removes a tag.
 */
export function MessageSignalBar({
  message,
  currentUserId,
  usersById,
  placement = "row",
}: MessageSignalBarProps) {
  const t = useTranslations("App.Channels.Signals");
  const format = useFormatter();
  // The answer to a correction, scoped to the message.signal snapshot it came
  // from so newer realtime/refetch updates are never shadowed.
  const [overrideState, setOverrideState] = useState<{
    base: ChatRoomMessage["signal"];
    value: ChatMessageSignal | null;
  } | null>(null);
  const [isSaving, startSaving] = useTransition();
  const wizard = useOptionalNewTaskWizard();
  const touch = useMediaQuery("(hover: none)");
  const [sheetChip, setSheetChip] = useState<ChatSignalChip | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  // The "+N" goes with the expand: focus the first thing it showed.
  useFocusWhen(() => {
    for (const item of barRef.current?.querySelectorAll("[data-fold]") ?? []) {
      const target = item.matches("button, a")
        ? item
        : item.querySelector("button, a");
      if (target instanceof HTMLElement) return target;
    }
    return null;
  }, expanded);
  // Where focus goes when the sheet closes: the chip that opened it.
  const openerRef = useRef<HTMLButtonElement | null>(null);
  // Where focus goes after a removal: a row control that outlives the bar,
  // which goes with its last chip.
  const restoreRef = useRef<HTMLElement | null>(null);
  const signal =
    overrideState && overrideState.base === message.signal
      ? overrideState.value
      : (message.signal ?? null);
  if (!signal) return null;
  const chips = signalChips(signal, currentUserId);
  const loopClosed = signal.loopClosedAt != null;
  const offersTask = signal.tags.includes("commitment") && !loopClosed;
  const offersHandOff = signal.tags.includes("workRequest") && !loopClosed;
  if (chips.length === 0 && !loopClosed) return null;

  function applyResult(
    result: Awaited<ReturnType<typeof correctChatSignalTagAction>>,
  ) {
    if (!result.ok) {
      toast.error(t("error"));
      return;
    }
    setOverrideState({
      base: message.signal,
      value: result.value.signal ?? null,
    });
  }

  function correct(tags: readonly ChatSignalTag[], applies: boolean) {
    startSaving(async () => {
      try {
        for (const tag of tags) {
          applyResult(
            await correctChatSignalTagAction(message.id, tag, applies),
          );
        }
      } catch {
        toast.error(t("error"));
      }
    });
  }

  const nameLine = placement === "nameLine";
  const hasTask = offersTask && wizard != null;
  const hasHandOff = offersHandOff && wizard != null;
  // On the name line a narrow message shows its first chip and folds the rest
  // behind "+N", so the line never wraps until the reader asks for more.
  const foldedCount =
    (chips.length > 0 ? chips.length - 1 + (loopClosed ? 1 : 0) : 0) +
    (hasTask ? 1 : 0) +
    (hasHandOff ? 1 : 0);
  const folds = nameLine && !expanded && foldedCount > 0;
  // "" marks a foldable item once expanded, so focus can find it.
  const fold = folds ? "@max-3xl:hidden" : nameLine ? "" : undefined;

  const chipLabel = (chip: ChatSignalChip) =>
    signalChipLabel(chip, signal, t, format);

  function taskPrompt(): string {
    const names = new Map(
      [...(usersById ?? new Map())].map(([id, user]) => [id, user.name]),
    );
    // The whole message: a Coworker that cannot read the chat works from
    // this text alone.
    const author = chatMessageSenderName(message);
    const text = [
      author ? t("taskFrom", { name: author }) : "",
      chatMessageTextWithNames(message.content, names),
      message.quote ? chatRoomQuotePromptLine(message.quote) : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const due = signal?.commitmentDueAt
      ? `\n\n${t("taskDue", {
          date: format.dateTime(signal.commitmentDueAt, {
            weekday: "long",
            day: "numeric",
            month: "long",
          }),
        })}`
      : "";
    // Absolute, since a Coworker reading the Task is not inside the app.
    const source = new URL(
      chatRoomMessageHref(message.roomId, message.id),
      window.location.origin,
    );
    return `${text}${due}\n\n${t("taskSource")} ${source}`;
  }

  function openTask(assigneeId?: string) {
    if (!wizard) return;
    wizard.openNewTaskWizard({
      prompt: taskPrompt(),
      assigneeId: assigneeId ?? null,
      onTaskCreated: (taskId) => {
        void setChatSignalLoopAction(message.id, {
          closed: true,
          taskId,
        })
          .then(applyResult)
          .catch(() => {
            toast.error(t("error"));
          });
      },
    });
  }

  return (
    <div
      data-testid="message-signal-bar"
      ref={barRef}
      data-expanded={nameLine && expanded ? "" : undefined}
      className={cn(
        "flex items-center gap-1",
        nameLine
          ? // Its 24px chips overhang the 20px name line instead of growing it.
            "animate-in fade-in -my-0.5 self-center duration-300 motion-reduce:animate-none"
          : "mt-1",
        // Folded, it leaves the name its floor and the time their room
        // (8.5rem) and truncates its first tag in the rest. Flex shrink alone
        // left it at its content width and pushed it past the column.
        // ponytail: the cap does not count an edited or pinned label on the
        // line; one of those can still push the bar past a phone's column.
        nameLine && !expanded
          ? "max-w-[calc(100%-8.5rem)] min-w-0"
          : "flex-wrap",
      )}
    >
      {chips.map((chip, index) => (
        <SignalChip
          key={chip}
          fold={index > 0 ? fold : undefined}
          iconOnly={nameLine && !expanded}
          chip={chip}
          label={chipLabel(chip)}
          touch={touch}
          disabled={isSaving}
          onOpen={(opener) => {
            openerRef.current = opener;
            setSheetChip(chip);
            setSheetOpen(true);
          }}
          onRemove={() => correct(chipTags(chip, signal), false)}
        />
      ))}
      {folds ? (
        <button
          type="button"
          className="hit-area bg-muted text-muted-foreground h-6 shrink-0 rounded-md px-1.5 text-xs font-medium tabular-nums @3xl:hidden"
          onClick={() => setExpanded(true)}
        >
          +{foldedCount}
          <span className="sr-only"> {t("showAllTags")}</span>
        </button>
      ) : null}
      <TagActionsSheet
        chip={sheetChip}
        labelFor={chipLabel}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        openerRef={openerRef}
        restoreRef={restoreRef}
        onRemove={(chip) => {
          setSheetOpen(false);
          correct(chipTags(chip, signal), false);
        }}
      />
      {loopClosed ? (
        signal.loopTaskId ? (
          <Link
            href={`/tasks/${signal.loopTaskId}`}
            data-fold={chips.length > 0 ? "" : undefined}
            className={cn(
              "text-muted-foreground px-1 text-xs hover:underline",
              chips.length > 0 && fold,
            )}
          >
            {t("taskMade")}
          </Link>
        ) : (
          <span
            data-fold={chips.length > 0 ? "" : undefined}
            className={cn(
              "text-muted-foreground px-1 text-xs",
              chips.length > 0 && fold,
            )}
          >
            {t("loopClosed")}
          </span>
        )
      ) : null}
      {hasTask ? (
        <TextAction
          fold={fold}
          onClick={() =>
            // Whoever made the commitment owns it.
            openTask(
              message.sender.type === "user"
                ? message.sender.user.id
                : undefined,
            )
          }
        >
          {t("makeTask")}
        </TextAction>
      ) : null}
      {hasHandOff ? (
        <HandOffPopover messageId={message.id} onPick={openTask} fold={fold} />
      ) : null}
      <TagEditor
        signal={signal}
        disabled={isSaving}
        onToggle={(tag, applies) => correct([tag], applies)}
      />
      {isSaving ? (
        <Loader2
          className="text-muted-foreground size-3 animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      ) : null}
    </div>
  );
}

/**
 * One chip. With a pointer its `×` removes the tag; on a touch screen the
 * whole chip opens the tag's actions instead, so a tap alone keeps it.
 */
function SignalChip({
  fold,
  iconOnly = false,
  chip,
  label,
  touch,
  disabled,
  onOpen,
  onRemove,
}: {
  /** Set on a chip the name line folds: hidden while narrow, and focusable after expand. */
  fold?: string;
  /**
   * On a narrow name line the chip shows its icon only, so the sender's
   * name keeps its room. The label stays its accessible name and tooltip,
   * and shows once the reader expands the line.
   */
  iconOnly?: boolean;
  chip: ChatSignalChip;
  label: string;
  touch: boolean;
  disabled: boolean;
  onOpen: (opener: HTMLButtonElement) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("App.Channels.Signals");
  const Icon = CHIP_ICONS[chip];
  const chipClass = cn(
    "group/chip inline-flex h-6 min-w-0 items-center gap-1 rounded-md ps-1.5 text-xs font-medium",
    chipTone(chip),
    fold,
    // Icon only, it keeps a full 24px target instead of shrinking a hair.
    iconOnly && "@max-3xl:min-w-6",
  );
  const labelClass = cn("min-w-0 truncate", iconOnly && "@max-3xl:sr-only");
  if (touch) {
    return (
      <button
        type="button"
        data-chip={chip}
        data-fold={fold === undefined ? undefined : ""}
        aria-haspopup="dialog"
        title={label}
        disabled={disabled}
        className={cn(chipClass, "hit-area press pe-1.5 disabled:opacity-50")}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <Icon className="size-3 shrink-0" aria-hidden />
        <span className={labelClass}>{label}</span>
      </button>
    );
  }
  return (
    <span
      data-chip={chip}
      data-fold={fold === undefined ? undefined : ""}
      title={label}
      className={cn(chipClass, "pe-0.5")}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className={labelClass}>{label}</span>
      <button
        type="button"
        disabled={disabled}
        aria-label={t("removeTag", { tag: label })}
        title={t("removeTag", { tag: label })}
        className="hit-area hover:bg-background grid size-4 shrink-0 place-items-center rounded-sm opacity-60 hover:opacity-100 focus-visible:opacity-100"
        onClick={onRemove}
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}

/**
 * The message row's own actions button, which every row with actions keeps
 * mounted; else the row itself.
 */
function survivingRowControl(from: HTMLElement | null): HTMLElement | null {
  const row = from?.closest("article");
  if (!row) return null;
  const actions = row.querySelector<HTMLElement>(
    "[data-message-actions-trigger]",
  );
  if (actions) return actions;
  row.tabIndex = -1;
  return row;
}

/** A touch chip's actions, in the same bottom sheet as a message's own. */
function TagActionsSheet({
  chip,
  labelFor,
  open,
  onOpenChange,
  openerRef,
  restoreRef,
  onRemove,
}: {
  /** Null until a chip is tapped; it stays set while the sheet closes. */
  chip: ChatSignalChip | null;
  labelFor: (chip: ChatSignalChip) => string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The chip that opened the sheet, where focus returns. */
  openerRef: RefObject<HTMLButtonElement | null>;
  /** Set on removal to a row control that survives the chip and the bar. */
  restoreRef: RefObject<HTMLElement | null>;
  onRemove: (chip: ChatSignalChip) => void;
}) {
  const t = useTranslations("App.Channels.Signals");
  const tChannels = useTranslations("App.Channels");
  const removed = useRef(false);
  if (!chip) return null;

  function returnFocus(event: Event) {
    event.preventDefault();
    const target = removed.current ? restoreRef.current : openerRef.current;
    removed.current = false;
    target?.focus();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onCloseAutoFocus={returnFocus}
        className="gap-0 rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="items-center gap-2 pt-5 pb-3">
          <SheetTitle>{t("tagSheetTitle", { tag: labelFor(chip) })}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("editTagsNote")}
          </SheetDescription>
        </SheetHeader>
        <div className="border-border flex flex-col gap-1 border-t px-2 py-2">
          {chip === "decisionMade" ? (
            <Button
              asChild
              variant="ghost"
              className="h-11 justify-start gap-3 px-3"
            >
              <Link
                href={CHAT_DECISIONS_PATH}
                onClick={() => onOpenChange(false)}
              >
                <Gavel className="size-4 shrink-0" aria-hidden />
                {t("openInDecisions")}
              </Link>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            className="text-destructive hover:text-destructive h-11 justify-start gap-3 px-3"
            onClick={() => {
              removed.current = true;
              restoreRef.current = survivingRowControl(openerRef.current);
              onRemove(chip);
            }}
          >
            <X className="size-4 shrink-0" aria-hidden />
            {t("removeTagAction")}
          </Button>
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              className="h-11 justify-center px-3"
            >
              {tChannels("Actions.cancel")}
            </Button>
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function TextAction({
  children,
  onClick,
  fold,
}: {
  children: ReactNode;
  onClick?: () => void;
  fold?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-fold={fold === undefined ? undefined : ""}
      className={cn(
        "text-foreground h-6 rounded-md px-1.5 text-xs font-medium underline underline-offset-4",
        fold,
      )}
    >
      {children}
    </button>
  );
}

/** The tag editor: the message's tags first with a word for how sure Jev was, then the rest. */
function TagEditor({
  signal,
  disabled,
  onToggle,
}: {
  signal: ChatMessageSignal;
  disabled: boolean;
  onToggle: (tag: ChatSignalTag, applies: boolean) => void;
}) {
  const t = useTranslations("App.Channels.Signals");
  const titleId = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("editTags")}
          title={t("editTags")}
          className="text-muted-foreground hover:text-foreground hit-area focus-visible:ring-ring grid size-6 shrink-0 place-items-center rounded-md opacity-0 outline-hidden group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          data-testid="message-signal-edit"
        >
          <Tags className="size-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 p-3"
        aria-labelledby={titleId}
      >
        <TagEditorLists
          titleId={titleId}
          signal={signal}
          disabled={disabled}
          onToggle={onToggle}
        />
        <p className="text-muted-foreground mt-3 text-xs text-pretty">
          {t("editTagsNote")}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** Mounts with the popover, so its snapshot is the tags as it opened. */
function TagEditorLists({
  titleId,
  signal,
  disabled,
  onToggle,
}: {
  /** The popover's title, which also names the first list. */
  titleId: string;
  signal: ChatMessageSignal;
  disabled: boolean;
  onToggle: (tag: ChatSignalTag, applies: boolean) => void;
}) {
  const t = useTranslations("App.Channels.Signals");
  const [appliedAtOpen] = useState(() => signal.tags);
  const moreId = useId();
  const { applied, more } = tagEditorRows(signal, appliedAtOpen);

  function row(tag: ChatSignalTag, confidence: TagConfidence | null) {
    return (
      <li key={tag}>
        <label
          className={cn(
            "flex items-center gap-2 px-2 py-1 text-sm",
            !disabled && cn(POPOVER_ROW_CLASS, "cursor-pointer"),
          )}
        >
          <Checkbox
            checked={signal.tags.includes(tag)}
            disabled={disabled}
            onCheckedChange={(checked) => onToggle(tag, checked === true)}
          />
          <span className="flex-1">{t(`Tags.${tag}`)}</span>
          {confidence ? (
            <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-xs whitespace-nowrap">
              {t(`Confidence.${confidence}`)}
            </span>
          ) : null}
        </label>
      </li>
    );
  }

  return (
    <>
      <p id={titleId} className="mb-2 text-xs font-medium">
        {t("editTagsTitle")}
      </p>
      {applied.length > 0 ? (
        <ul aria-labelledby={titleId} className="-mx-2 flex flex-col">
          {applied.map(({ tag, confidence }) => row(tag, confidence))}
        </ul>
      ) : null}
      {applied.length > 0 && more.length > 0 ? (
        <p
          id={moreId}
          className="border-border text-muted-foreground mt-2 mb-1 border-t pt-2 text-xs font-medium"
        >
          {t("moreTags")}
        </p>
      ) : null}
      {more.length > 0 ? (
        <ul
          aria-labelledby={applied.length > 0 ? moreId : titleId}
          className="-mx-2 flex flex-col"
        >
          {more.map((tag) => row(tag, null))}
        </ul>
      ) : null}
    </>
  );
}

type HandOffSuggestionsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "loaded"; items: ChatSignalRoutingSuggestion[] };

/** A work request's hand-off: fitting Coworkers, read when it opens. */
function HandOffPopover({
  messageId,
  onPick,
  fold,
}: {
  messageId: string;
  onPick: (coworkerId?: string) => void;
  fold?: string;
}) {
  const t = useTranslations("App.Channels.Signals");
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<HandOffSuggestionsState>({
    status: "idle",
  });
  const inFlightRef = useRef(false);

  function loadSuggestions() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setState({ status: "loading" });
    void suggestChatCoworkersAction(messageId)
      .then((result) => {
        if (!result.ok) {
          setState({ status: "error" });
          return;
        }
        setState({ status: "loaded", items: result.value });
      })
      .catch(() => {
        setState({ status: "error" });
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next && (state.status === "idle" || state.status === "error")) {
      loadSuggestions();
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "text-foreground h-6 rounded-md px-1.5 text-xs font-medium underline underline-offset-4",
            fold,
          )}
          data-fold={fold === undefined ? undefined : ""}
          data-testid="message-signal-hand-off"
        >
          {t("handOff")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        {state.status === "idle" || state.status === "loading" ? (
          <p className="text-muted-foreground flex items-center gap-2 px-2 py-1.5 text-sm">
            <Loader2
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden
            />
            {t("findingCoworkers")}
          </p>
        ) : state.status === "error" ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 px-2 py-1">
              <p className="text-muted-foreground text-sm">{t("error")}</p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={loadSuggestions}
              >
                {t("retry")}
              </Button>
            </div>
            <button
              type="button"
              className={cn(
                POPOVER_ROW_CLASS,
                "text-foreground w-full px-2 py-1.5 text-start text-sm font-medium",
              )}
              onClick={() => {
                setOpen(false);
                onPick();
              }}
            >
              {t("createTask")}
            </button>
          </div>
        ) : (
          <ul className="flex flex-col">
            {state.items.map((suggestion) => (
              <li key={suggestion.coworkerId}>
                <button
                  type="button"
                  className={cn(
                    POPOVER_ROW_CLASS,
                    "flex w-full items-center gap-2 px-2 py-1.5 text-start",
                  )}
                  onClick={() => {
                    setOpen(false);
                    onPick(suggestion.coworkerId);
                  }}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">
                      {suggestion.name}
                    </span>
                    {suggestion.caption ? (
                      <span className="text-muted-foreground truncate text-xs">
                        {suggestion.caption}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {t("fit", {
                      fit: format.number(suggestion.fit, { style: "percent" }),
                    })}
                  </span>
                </button>
              </li>
            ))}
            {state.items.length === 0 ? (
              <li className="text-muted-foreground px-2 py-1.5 text-sm">
                {t("noCoworkerFits")}
              </li>
            ) : null}
            <li>
              <button
                type="button"
                className={cn(
                  POPOVER_ROW_CLASS,
                  "text-foreground w-full px-2 py-1.5 text-start text-sm font-medium",
                )}
                onClick={() => {
                  setOpen(false);
                  onPick();
                }}
              >
                {t("createTask")}
              </button>
            </li>
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
