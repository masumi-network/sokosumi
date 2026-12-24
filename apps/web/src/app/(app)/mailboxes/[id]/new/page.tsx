import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

import { mailboxService } from "@/lib/services/mailbox.service";
import { ComposePause } from "../compose-pause";
import { MailboxCompose } from "./mailbox-compose.client";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("newEmail") };
}

export default async function NewMailboxEmailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const { id } = await params;
  const [list, t] = await Promise.all([
    mailboxService.list(),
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
        mailboxId={id}
        canAttach={mailbox.canAttach}
        from={`${mailbox.displayName} <${mailbox.address}>`}
      />
    </>
  );
}
