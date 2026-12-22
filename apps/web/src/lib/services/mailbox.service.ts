import "server-only";

import type {
  MailboxList,
  MailboxThread,
  MailboxThreadPage,
} from "@sokosumi/core-client";
import { cache } from "react";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";

/**
 * Core answers 404 (or 403) when the Mailbox is gone, belongs to another
 * Workspace or the caller left its roster; Mailbox pages drop what they show.
 */
async function unlessGone<T>(read: Promise<{ data: T }>): Promise<T | null> {
  try {
    return (await read).data;
  } catch (error) {
    if (
      error instanceof CoreApiRequestError &&
      (error.status === 403 || error.status === 404)
    ) {
      return null;
    }
    throw error;
  }
}

export const mailboxService = {
  /** Closed by default: a failed read hides the feature (spec, access gate). */
  isEnabled: cache(
    (): Promise<boolean> =>
      coreClient
        .getMailboxesAvailability()
        .then((response) => response.data.enabled)
        .catch(() => false),
  ),

  /** For the navigation: at least one Mailbox to open. A failed read hides it. */
  async hasOpenable(): Promise<boolean> {
    if (!(await mailboxService.isEnabled())) return false;
    const list = await mailboxService.list().catch(() => null);
    // Managers also get the Mailboxes they cannot open, with access null.
    return list?.mailboxes.some(({ access }) => access !== null) ?? false;
  },

  list(): Promise<MailboxList | null> {
    return unlessGone(coreClient.getMailboxes());
  },

  threads(id: string, cursor?: string): Promise<MailboxThreadPage | null> {
    return unlessGone(coreClient.getMailboxThreads(id, cursor));
  },

  thread(
    id: string,
    threadId: string,
    cursor?: string,
  ): Promise<MailboxThread | null> {
    return unlessGone(coreClient.getMailboxThread(id, threadId, cursor));
  },
};
