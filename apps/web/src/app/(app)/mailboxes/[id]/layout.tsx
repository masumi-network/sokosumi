import type { ReactNode } from "react";

import { RefreshOnNewMail } from "../refresh-on-new-mail.client";
import { MailboxPanes } from "./mailbox-panes.client";

// Its pages wait for the gate and the roster (ADR 0098).
export const instant = false;

/** `list` is its own slot, so opening a thread keeps its tab, page and scroll. */
export default async function MailboxLayout({
  children,
  list,
  params,
}: {
  children: ReactNode;
  list: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <>
      <RefreshOnNewMail mailboxId={id} />
      <MailboxPanes list={list}>{children}</MailboxPanes>
    </>
  );
}
