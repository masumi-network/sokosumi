"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { getMailboxEmailHtmlAction } from "@/lib/actions/mailbox/action";

interface MailboxEmailBodyProps {
  mailboxId: string;
  threadId: string;
  emailId: string;
  subject: string;
  /** The plain text, shown until the reader asks for the formatted version. */
  children: ReactNode;
}

/** Plain text first; "Show formatted" reads the HTML and renders it in a frame that can run and load nothing. */
export function MailboxEmailBody({
  children,
  subject,
  ...email
}: MailboxEmailBodyProps) {
  const t = useTranslations("App.Mailboxes.Formatted");
  const tMail = useTranslations("App.Mailboxes");
  const [formatted, setFormatted] = useState<{
    document: string;
    truncated: boolean;
  } | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleToggle() {
    if (formatted) return setFormatted(null);
    startTransition(async () => {
      setHasFailed(false);
      try {
        const [result, { formattedMailDocument }] = await Promise.all([
          getMailboxEmailHtmlAction(email),
          // The sanitizer loads only for who opens a formatted email.
          import("./formatted-mail"),
        ]);
        if (!result.ok) return setHasFailed(true);
        setFormatted({
          document: formattedMailDocument(result.value.html, {
            subject,
            show: tMail("showQuoted"),
            quoted: tMail("quotedText"),
            unchecked: tMail("quotedUnchecked"),
          }),
          truncated: result.value.truncated,
        });
      } catch {
        setHasFailed(true);
      }
    });
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      {formatted ? (
        <>
          <iframe
            title={t("title")}
            srcDoc={formatted.document}
            // Never add allow-scripts or allow-same-origin: a stranger wrote this.
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            className="border-border h-[70dvh] w-full rounded-md border"
          />
          <p className="text-muted-foreground text-sm">
            {t(formatted.truncated ? "truncated" : "imagesBlocked")}
          </p>
        </>
      ) : (
        children
      )}
      {hasFailed ? (
        <p role="alert" className="text-destructive text-sm">
          {t("failed")}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        // The default hover gray is the gray of a received bubble.
        className="hover:bg-background -ms-3"
        loading={isPending}
        onClick={handleToggle}
      >
        {t(formatted ? "hide" : "show")}
      </Button>
    </div>
  );
}
