import { readListQuery } from "../list-query";
import { ThreadList } from "../thread-list";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export default async function MailboxListPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    cursor?: string | string[];
    folder?: string | string[];
    view?: string | string[];
    words?: string | string[];
  }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return <ThreadList mailboxId={id} {...readListQuery(query)} />;
}
