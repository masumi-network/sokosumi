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
  type ReactNode,
  type RefObject,
  useContext,
  useImperativeHandle,
  useRef,
} from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type EmailAction = "reply" | "replyAll" | "forward";
type RunAction = (action: EmailAction) => void;

const EmailActionsContext = createContext<RefObject<
  Map<string, RunAction>
> | null>(null);

/** Lets an email's header open the forms that stand below the email. */
export function EmailActionsProvider({ children }: { children: ReactNode }) {
  const runners = useRef(new Map<string, RunAction>());
  return <EmailActionsContext value={runners}>{children}</EmailActionsContext>;
}

/** Runs what the header of this email asks for. */
export function useEmailActionRunner(emailId: string, run: RunAction) {
  const runners = useContext(EmailActionsContext);
  useImperativeHandle(
    (current: RunAction | null) => {
      if (current) runners?.current.set(emailId, current);
      else runners?.current.delete(emailId);
    },
    () => run,
  );
}

const headerActionsId = (emailId: string) => `email-actions-${emailId}`;

/** For a form that closed and has no button of its own to go back to. */
export function focusEmailHeaderActions(emailId: string) {
  document
    .getElementById(headerActionsId(emailId))
    ?.querySelector("button")
    ?.focus();
}

interface EmailHeaderActionsProps {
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
}: EmailHeaderActionsProps) {
  const t = useTranslations("App.Mailboxes");
  const runners = useContext(EmailActionsContext);
  const menuButton = useRef<HTMLButtonElement>(null);
  const picked = useRef<EmailAction>(null);
  const canReplyAll = canReply && canCopy;
  if (!canReply && !canForward) return null;

  const run = (action: EmailAction) => runners?.current.get(emailId)?.(action);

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
          onClick={() => run("reply")}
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
              run(action);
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
