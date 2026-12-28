"use client";

import {
  EllipsisVertical,
  Forward,
  ReplyAll,
  Reply as ReplyIcon,
  StickyNote,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type EmailAction = "reply" | "replyAll" | "forward" | "note";

/** The runner of the thread's note form; Resend's ids have no spaces. */
export const NOTE_FORM = "internal note";

export interface EmailAsk {
  action: EmailAction;
  /** What was pressed; the form it opens gives the focus back to it. */
  control: HTMLElement | null;
}

/** Settles once the form is open or has said why not. */
type RunAsk = (ask: EmailAsk) => Promise<void> | undefined;

const EmailActionsContext = createContext<RefObject<
  Map<string, RunAsk>
> | null>(null);

/** Lets the headers and the reply bar open the forms at the end of the thread. */
export function EmailActionsProvider({ children }: { children: ReactNode }) {
  const runners = useRef(new Map<string, RunAsk>());
  return <EmailActionsContext value={runners}>{children}</EmailActionsContext>;
}

/** Runs what is asked for this email. */
export function useEmailActionRunner(emailId: string, run: RunAsk) {
  const runners = useContext(EmailActionsContext);
  useImperativeHandle(
    (current: RunAsk | null) => {
      if (current) runners?.current.set(emailId, current);
      else runners?.current.delete(emailId);
    },
    () => run,
  );
}

/** Asks for a form, and says which action is loading. */
function useAsk(emailId: string) {
  const runners = useContext(EmailActionsContext);
  const [loading, setLoading] = useState<EmailAction | null>(null);
  async function ask(action: EmailAction, control: HTMLElement | null) {
    const opening = runners?.current.get(emailId)?.({ action, control });
    if (!opening) return;
    setLoading(action);
    await opening.finally(() => setLoading(null));
  }
  return { ask, loading };
}

const headerActionsId = (emailId: string) => `email-actions-${emailId}`;

/** After a form closed: back to what opened it, if that is still on screen. */
export function focusOpener(emailId: string, control: HTMLElement | null) {
  control?.focus();
  if (control && document.activeElement === control) return;
  document
    .getElementById(headerActionsId(emailId))
    ?.querySelector("button")
    ?.focus();
}

interface EmailActionsProps {
  emailId: string;
  /** Who wrote the email. */
  name: string;
  canReply: boolean;
  /** Reply all and Forward may reach new people. */
  canCopy: boolean;
  canForward: boolean;
}

export function EmailHeaderActions({
  emailId,
  name,
  canReply,
  canCopy,
  canForward,
}: EmailActionsProps) {
  const t = useTranslations("App.Mailboxes");
  const { ask, loading } = useAsk(emailId);
  const menuButton = useRef<HTMLButtonElement>(null);
  const picked = useRef<EmailAction>(null);
  const canReplyAll = canReply && canCopy;
  if (!canReply && !canForward) return null;

  return (
    <div
      id={headerActionsId(emailId)}
      // As high as the line it stands in.
      className="-my-3 -mr-2 flex shrink-0 self-start md:-my-1.5"
    >
      {canReply ? (
        <Button
          size="icon"
          variant="ghost"
          className="size-10 md:size-8"
          aria-label={t("Reply.openTo", { name })}
          loading={loading === "reply"}
          disabled={loading !== null}
          onClick={(event) => void ask("reply", event.currentTarget)}
        >
          <ReplyIcon aria-hidden />
        </Button>
      ) : null}
      {canReplyAll || canForward ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menuButton}
              size="icon"
              variant="ghost"
              className="size-10 md:size-8"
              aria-label={t("Reply.more", { name })}
              loading={loading === "replyAll"}
            >
              <EllipsisVertical aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            // Only now: the closing menu would take the focus from the form.
            onCloseAutoFocus={(event) => {
              const action = picked.current;
              picked.current = null;
              if (!action) return;
              event.preventDefault();
              menuButton.current?.focus();
              void ask(action, menuButton.current);
            }}
          >
            {canReplyAll ? (
              <DropdownMenuItem
                onSelect={() => {
                  picked.current = "replyAll";
                }}
              >
                <ReplyAll aria-hidden />
                {t("Reply.openAll")}
              </DropdownMenuItem>
            ) : null}
            {canForward ? (
              <DropdownMenuItem
                onSelect={() => {
                  picked.current = "forward";
                }}
              >
                <Forward aria-hidden />
                {t("Forward.open")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

const HIDDEN_BESIDE_EMAIL_FORM = "group-has-[[data-form=email]]/thread:hidden";

/**
 * The end of the thread: answers the newest received email that takes a reply,
 * if there is one, and adds an internal note. A button is hidden while its form
 * is open above it. Not removed: the form gives the focus back to it.
 */
export function ReplyBar({
  emailId = "",
  name = "",
  canReply,
  canCopy,
  canForward,
  canNote,
}: Partial<EmailActionsProps> & { canNote?: boolean }) {
  const t = useTranslations("App.Mailboxes");
  const { ask, loading } = useAsk(emailId);
  const { ask: askNote } = useAsk(NOTE_FORM);
  return (
    <li className="flex flex-wrap gap-2">
      {canReply ? (
        <Button
          variant="outline"
          className={cn(
            HIDDEN_BESIDE_EMAIL_FORM,
            "text-muted-foreground min-w-0 flex-1 basis-60 justify-start font-normal",
          )}
          loading={loading === "reply"}
          disabled={loading !== null}
          onClick={(event) => void ask("reply", event.currentTarget)}
        >
          <bdi className="truncate">{t("Reply.bar", { name })}</bdi>
        </Button>
      ) : null}
      {canReply && canCopy ? (
        <Button
          className={HIDDEN_BESIDE_EMAIL_FORM}
          loading={loading === "replyAll"}
          disabled={loading !== null}
          onClick={(event) => void ask("replyAll", event.currentTarget)}
        >
          <ReplyAll aria-hidden />
          {t("Reply.openAll")}
        </Button>
      ) : null}
      {canForward ? (
        <Button
          className={HIDDEN_BESIDE_EMAIL_FORM}
          disabled={loading !== null}
          onClick={(event) => void ask("forward", event.currentTarget)}
        >
          <Forward aria-hidden />
          {t("Forward.open")}
        </Button>
      ) : null}
      {canNote ? (
        <Button
          className="group-has-[[data-form=note]]/thread:hidden"
          disabled={loading !== null}
          onClick={(event) => void askNote("note", event.currentTarget)}
        >
          <StickyNote aria-hidden />
          {t("Note.name")}
        </Button>
      ) : null}
    </li>
  );
}
