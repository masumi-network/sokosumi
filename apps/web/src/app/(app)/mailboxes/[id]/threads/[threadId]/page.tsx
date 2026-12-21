import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { SenderCheckBadge } from "../../../sender-check-badge";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

interface MailboxThreadPageProps {
  params: Promise<{ id: string; threadId: string }>;
}

/** One thread, oldest first, as plain text only (ticket 02; formatted is 03). */
export default async function MailboxThreadPage({
  params,
}: MailboxThreadPageProps) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const { id, threadId } = await params;
  const [thread, t, format] = await Promise.all([
    mailboxService.thread(id, threadId),
    getTranslations("App.Mailboxes"),
    getFormatter(),
  ]);
  // Gone, another Workspace's or off the roster: drop it (spec, UI).
  if (!thread) redirect("/mailboxes");

  return (
    <>
      <div className="flex flex-col gap-1">
        <Link
          href={`/mailboxes/${id}`}
          className="text-muted-foreground w-fit text-sm hover:underline"
        >
          {t("backToThreads")}
        </Link>
        <h1 className="text-2xl font-light tracking-tight break-words">
          {thread.emails[0]?.subject || t("noSubject")}
        </h1>
      </div>
      <ol className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {thread.emails.map((email) => {
          const replyTo = email.replyTo.filter(
            (address) => address !== email.from,
          );
          return (
            <li
              key={email.id}
              className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-3 p-4")}
            >
              <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("from")}</dt>
                <dd className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 break-all">{email.from}</span>
                  {email.senderCheck ? (
                    <SenderCheckBadge
                      check={email.senderCheck}
                      label={t(`senderCheck.${email.senderCheck}`)}
                    />
                  ) : null}
                </dd>
                {replyTo.length > 0 ? (
                  <>
                    <dt className="text-muted-foreground">{t("replyTo")}</dt>
                    <dd className="min-w-0 break-all">{replyTo.join(", ")}</dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">{t("received")}</dt>
                <dd>
                  <time dateTime={email.receivedAt}>
                    {format.dateTime(
                      new Date(email.receivedAt),
                      "dateTimeMedium",
                    )}
                  </time>
                </dd>
              </dl>
              {email.text ? (
                <p className="text-sm break-words whitespace-pre-wrap">
                  {email.text}
                </p>
              ) : (
                <p className="text-muted-foreground text-sm">{t("noText")}</p>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
