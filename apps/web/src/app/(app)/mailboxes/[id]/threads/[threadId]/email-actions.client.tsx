"use client";

import {
  EllipsisVertical,
  Forward,
  ReplyAll,
  Reply as ReplyIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  createContext,
  Fragment,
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

type EmailAction = "reply" | "replyAll" | "forward";

export interface EmailAsk {
  action: EmailAction;
  /** What was pressed; it gets the focus back. */
  control: HTMLElement | null;
  isFromBar: boolean;
}

/** Settles once the form is open or has said why not. */
type RunAsk = (ask: EmailAsk) => Promise<void> | undefined;

/** What the list needs to know of the forms of one email. */
interface FormsState {
  /** Asked for from the reply bar, else from the email's header. */
  isFromBar?: boolean;
  hasReply?: boolean;
  hasForward?: boolean;
}

const EmailActionsContext = createContext<{
  runners: RefObject<Map<string, RunAsk>>;
  forms: Record<string, FormsState>;
  update: (emailId: string, patch: FormsState) => void;
} | null>(null);

interface ThreadEmailsProps {
  /** Each an `<li>`, with the forms that answer it. */
  emails: { id: string; email: ReactNode; forms: ReactNode }[];
  /** The email the reply bar answers. */
  answeredId: string | undefined;
  bar: ReactNode;
}

/**
 * The emails, each with one place for its forms: right below it, or at the end
 * of the thread when the reply bar opened them.
 */
export function ThreadEmails({ emails, answeredId, bar }: ThreadEmailsProps) {
  const runners = useRef(new Map<string, RunAsk>());
  const [forms, setForms] = useState<Record<string, FormsState>>({});
  const update = (emailId: string, patch: FormsState) =>
    setForms((all) => ({ ...all, [emailId]: { ...all[emailId], ...patch } }));
  const atEnd = emails.find(
    ({ id }) => id === answeredId && forms[id]?.isFromBar,
  );
  const formsOf = ({ id, forms }: ThreadEmailsProps["emails"][number]) => (
    <Fragment key={`forms-${id}`}>{forms}</Fragment>
  );
  return (
    <EmailActionsContext value={{ runners, forms, update }}>
      <ol className="flex flex-col gap-4 @4xl/mail:**:scroll-mt-32">
        {/* One array: React keeps a form that moves only among the same siblings. */}
        {[
          ...emails.flatMap((item) => [
            <Fragment key={item.id}>{item.email}</Fragment>,
            item === atEnd ? null : formsOf(item),
          ]),
          atEnd ? formsOf(atEnd) : null,
          <Fragment key="bar">{bar}</Fragment>,
        ]}
      </ol>
    </EmailActionsContext>
  );
}

/** Runs what is asked for this email, and tells the list what is open. */
export function useEmailForms(emailId: string, run: RunAsk) {
  const context = useContext(EmailActionsContext);
  useImperativeHandle(
    (current: RunAsk | null) => {
      if (current) context?.runners.current.set(emailId, current);
      else context?.runners.current.delete(emailId);
    },
    () => run,
  );
  return (patch: FormsState) => context?.update(emailId, patch);
}

/** Asks for a form, and says which action is loading. */
function useAsk(emailId: string, isFromBar: boolean) {
  const context = useContext(EmailActionsContext);
  const [loading, setLoading] = useState<EmailAction | null>(null);
  async function ask(action: EmailAction, control: HTMLElement | null) {
    const opening = context?.runners.current.get(emailId)?.({
      action,
      control,
      isFromBar,
    });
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
  const { ask, loading } = useAsk(emailId, false);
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

/**
 * The end of the thread: answers the newest received email that takes a reply.
 * Only hidden while a form of that email is open, so the focus can come back.
 */
export function ReplyBar({
  emailId,
  name,
  canReply,
  canCopy,
  canForward,
}: EmailActionsProps) {
  const t = useTranslations("App.Mailboxes");
  const forms = useContext(EmailActionsContext)?.forms[emailId];
  const { ask, loading } = useAsk(emailId, true);
  return (
    <li
      hidden={forms?.hasReply || forms?.hasForward}
      className="flex flex-wrap gap-2"
    >
      {canReply ? (
        <Button
          variant="outline"
          className="text-muted-foreground min-w-0 flex-1 basis-60 justify-start font-normal"
          loading={loading === "reply"}
          disabled={loading !== null}
          onClick={(event) => void ask("reply", event.currentTarget)}
        >
          <bdi className="truncate">{t("Reply.bar", { name })}</bdi>
        </Button>
      ) : null}
      {canReply && canCopy ? (
        <Button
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
          disabled={loading !== null}
          onClick={(event) => void ask("forward", event.currentTarget)}
        >
          <Forward aria-hidden />
          {t("Forward.open")}
        </Button>
      ) : null}
    </li>
  );
}
