import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/page-header";
import { mailboxService } from "@/lib/services/mailbox.service";
import { userService } from "@/lib/services/user.service";
import { MailboxRoster } from "./mailbox-roster.client";
import { MailboxSharing } from "./mailbox-sharing.client";

// Wait for the gate and the manager check before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

async function loadOrganizationPeople() {
  const organizationId = await userService.getActiveOrganizationId();
  if (!organizationId) return [];
  const members = await userService.getOrganizationMembers(organizationId);
  return members.map(({ user }) => ({
    userId: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
  }));
}

export default async function MailboxMembersPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const { id } = await params;
  const [list, members, people, t] = await Promise.all([
    mailboxService.list(),
    mailboxService.members(id),
    loadOrganizationPeople(),
    getTranslations("App.Mailboxes"),
  ]);
  if (!list) notFound();
  const mailbox = list.mailboxes.find((candidate) => candidate.id === id);
  // Gone, another Workspace's or not theirs to manage.
  if (!mailbox || !members) redirect("/mailboxes");

  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href="/mailboxes"
          className="text-muted-foreground w-fit text-sm hover:underline"
        >
          {t("backToMailboxes")}
        </Link>
        <PageHeader
          title={<bdi title={mailbox.displayName}>{mailbox.displayName}</bdi>}
          className="pb-0"
        />
        <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
          <bdi>{mailbox.address}</bdi>
        </p>
      </div>
      <MailboxSharing
        mailboxId={id}
        sharedWithEveryone={mailbox.sharedWithEveryone}
      />
      {/* The roster decides nothing while everyone reads. */}
      {mailbox.sharedWithEveryone ? null : (
        <MailboxRoster
          mailboxId={id}
          mailboxName={mailbox.displayName}
          members={members}
          people={people}
        />
      )}
    </>
  );
}
