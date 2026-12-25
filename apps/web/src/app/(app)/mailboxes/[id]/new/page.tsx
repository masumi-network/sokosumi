import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

import type { OpenedMailboxDraft } from "@/lib/actions/mailbox/action";
import { getSession } from "@/lib/auth/auth.server";
import { CoreApiRequestError } from "@/lib/clients/core.client";
import { mailboxService } from "@/lib/services/mailbox.service";
import { ComposePause } from "../compose-pause";
import { MailboxCompose } from "./mailbox-compose.client";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("newEmail") };
}

/** Never throws: a refresh that fails must not take the open form with it. */
async function openDraft(
  mailboxId: string,
  draftId: string,
): Promise<OpenedMailboxDraft | "gone" | "failed"> {
  try {
    const [session, draft] = await Promise.all([
      getSession(),
      mailboxService.draft(mailboxId, draftId),
    ]);
    // A reply opens in its thread.
    if (draft.emailId) return "gone";
    return { ...draft, isMine: draft.editor?.id === session?.user.id };
  } catch (error) {
    const isGone =
      error instanceof CoreApiRequestError && (error.status ?? 500) < 500;
    return isGone ? "gone" : "failed";
  }
}

export default async function NewMailboxEmailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ draft?: string | string[] }>;
}) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [{ id }, { draft }] = await Promise.all([params, searchParams]);
  const draftId = typeof draft === "string" ? draft : undefined;
  const [list, saved, t] = await Promise.all([
    mailboxService.list(),
    draftId ? openDraft(id, draftId) : undefined,
    getTranslations("App.Mailboxes"),
  ]);
  if (!list) notFound();
  const mailbox = list.mailboxes.find((candidate) => candidate.id === id);
  if (!mailbox) redirect("/mailboxes");
  // Switched off, or a reader: Core refuses the send too.
  if (!mailbox.canCompose) redirect(`/mailboxes/${id}`);

  return (
    <>
      <h1 className="text-2xl font-light tracking-tight">{t("newEmail")}</h1>
      {mailbox.composePause ? (
        <ComposePause pause={mailbox.composePause} />
      ) : null}
      {/* It stays while paused, and can send: this page may be older than the
          pause's start or end, so only Core refuses. */}
      <MailboxCompose
        key={draftId}
        saved={saved}
        mailboxId={id}
        canAttach={mailbox.canAttach}
        from={`${mailbox.displayName} <${mailbox.address}>`}
      />
    </>
  );
}
