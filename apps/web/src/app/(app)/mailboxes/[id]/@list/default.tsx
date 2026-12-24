import { connection } from "next/server";

import MailboxesLoading from "../../loading";
import { BesideList } from "../beside-list.client";
import { loadThreadListAction } from "../load-thread-list.action";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

/** Beside a thread or a new email that was opened by its address. */
export default async function MailboxListDefault({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  return (
    <BesideList
      key={id}
      mailboxId={id}
      renderedAt={Date.now()}
      // Imported here, not by the client: Next.js then knows the rows it draws.
      load={loadThreadListAction}
      loading={<MailboxesLoading />}
    />
  );
}
