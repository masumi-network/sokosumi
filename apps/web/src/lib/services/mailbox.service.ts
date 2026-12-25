import "server-only";

import type {
  MailboxAssignee,
  MailboxDraftContent,
  MailboxDraftList,
  MailboxEmailHtml,
  MailboxList,
  MailboxMember,
  MailboxReplySent,
  MailboxReplyTarget,
  MailboxSavedDraft,
  MailboxThread,
  MailboxThreadPage,
  PatchMailboxThread,
  PostMailboxEmail,
  PostMailboxForward,
  PostMailboxReply,
  PostMailboxThreadNote,
  PutMailboxDraft,
} from "@sokosumi/core-client";
import { cache } from "react";
import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";
import type { MailboxFolder, MailboxView } from "@/lib/clients/core.mailboxes";

/** What the navigation shows of a Mailbox. */
export type NavMailbox = Pick<
  MailboxList["mailboxes"][number],
  "id" | "displayName" | "address"
> & { unreadThreadCount: number };

/** What the reader has under Mailboxes; neither means no navigation entry. */
export interface MailboxNavigation {
  openable: NavMailbox[];
  /** They manage at least one Mailbox here, whether they can open it or not. */
  manages: boolean;
}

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

  /**
   * For the navigation: the Mailboxes the reader can open, without their
   * addresses, and whether they manage any. A failed read hides them all.
   */
  async navigation(): Promise<MailboxNavigation> {
    if (!(await mailboxService.isEnabled()))
      return { openable: [], manages: false };
    const list = await mailboxService.list().catch((error: unknown) => {
      // Class and request id only: an error message could carry an address.
      console.warn("[mailbox.service] navigation list read failed", {
        errorName: error instanceof Error ? error.name : typeof error,
        requestId:
          error instanceof CoreApiRequestError ? error.requestId : undefined,
      });
      return null;
    });
    const mailboxes = list?.mailboxes ?? [];
    return {
      // Managers also get the Mailboxes they cannot open, with access null.
      openable: mailboxes
        .filter(({ access }) => access !== null)
        .map(({ id, displayName, address, unreadThreadCount }) => ({
          id,
          displayName,
          address,
          // A Core deployed before this page sends no count.
          unreadThreadCount: unreadThreadCount ?? 0,
        })),
      // Core sends the cap to managers only.
      manages: list?.cap !== undefined,
    };
  },

  /** Read once per request: the list and the thread beside it both ask. */
  list: cache(
    (): Promise<MailboxList | null> => unlessGone(coreClient.getMailboxes()),
  ),

  threads(
    id: string,
    view: MailboxView,
    cursor?: string,
  ): Promise<MailboxThreadPage | null> {
    return unlessGone(coreClient.getMailboxThreads(id, view, cursor));
  },

  /** `"refused"`: too long, or words Resend does not take. */
  search(
    id: string,
    q: string,
    cursor?: string,
  ): Promise<MailboxThreadPage | "refused" | null> {
    return unlessGone(coreClient.searchMailboxThreads(id, q, cursor)).catch(
      (error: unknown) => {
        if (error instanceof CoreApiRequestError && error.status === 422)
          return "refused";
        throw error;
      },
    );
  },

  thread(
    id: string,
    threadId: string,
    cursor?: string,
  ): Promise<MailboxThread | null> {
    return unlessGone(coreClient.getMailboxThread(id, threadId, cursor));
  },

  /** As the sender wrote it: only for `formattedMailDocument`. */
  async emailHtml(
    id: string,
    threadId: string,
    emailId: string,
  ): Promise<MailboxEmailHtml> {
    return (await coreClient.getMailboxEmailHtml(id, threadId, emailId)).data;
  },

  async replyTarget(
    id: string,
    threadId: string,
    emailId: string,
  ): Promise<MailboxReplyTarget> {
    return (await coreClient.getMailboxReplyTarget(id, threadId, emailId)).data;
  },

  async reply(
    id: string,
    threadId: string,
    reply: PostMailboxReply,
    files?: File[],
  ): Promise<MailboxReplySent> {
    return (await coreClient.postMailboxReply(id, threadId, reply, files)).data;
  },

  /** Null also for readers, who see no list of drafts. */
  drafts(id: string): Promise<MailboxDraftList | null> {
    return unlessGone(coreClient.getMailboxDrafts(id));
  },

  async draft(id: string, draftId: string): Promise<MailboxDraftContent> {
    return (await coreClient.getMailboxDraft(id, draftId)).data;
  },

  async saveDraft(
    id: string,
    draftId: string,
    draft: PutMailboxDraft,
    files?: File[],
  ): Promise<MailboxSavedDraft> {
    return (await coreClient.putMailboxDraft(id, draftId, draft, files)).data;
  },

  async takeOverDraft(
    id: string,
    draftId: string,
  ): Promise<MailboxDraftContent> {
    return (await coreClient.postMailboxDraftTakeOver(id, draftId)).data;
  },

  async discardDraft(
    id: string,
    draftId: string,
    revision: number,
  ): Promise<void> {
    await coreClient.deleteMailboxDraft(id, draftId, revision);
  },

  async sendNew(
    id: string,
    email: PostMailboxEmail,
    files?: File[],
  ): Promise<void> {
    await coreClient.postMailboxEmail(id, email, files);
  },

  async forward(
    id: string,
    threadId: string,
    emailId: string,
    forward: PostMailboxForward,
  ): Promise<void> {
    await coreClient.postMailboxForward(id, threadId, emailId, forward);
  },

  /** Who a thread can be assigned to, or null for anyone who may not reply. */
  assignees(id: string): Promise<NonNullable<MailboxAssignee>[] | null> {
    return unlessGone(coreClient.getMailboxAssignees(id)).then(
      (people) => people?.filter((person) => person !== null) ?? null,
    );
  },

  async changeThread(
    id: string,
    threadId: string,
    change: PatchMailboxThread,
  ): Promise<void> {
    await coreClient.patchMailboxThread(id, threadId, change);
  },

  /** Where the thread was before; null when unknown, also from a Core that does not say. */
  async moveThread(
    id: string,
    threadId: string,
    folder: MailboxFolder | "inbox",
  ): Promise<MailboxFolder | "inbox" | null> {
    const moved = await coreClient.patchMailboxThread(id, threadId, { folder });
    return moved?.data?.from ?? null;
  },

  async saveNote(
    id: string,
    threadId: string,
    note: PostMailboxThreadNote,
  ): Promise<void> {
    await coreClient.postMailboxThreadNote(id, threadId, note);
  },

  async deleteNote(
    id: string,
    threadId: string,
    noteId: string,
  ): Promise<void> {
    await coreClient.deleteMailboxThreadNote(id, threadId, noteId);
  },

  /** `through` is the `unreadThrough` of the thread as it was shown. */
  async markThreadRead(
    id: string,
    threadId: string,
    through: string,
  ): Promise<void> {
    await coreClient.postMailboxThreadRead(id, threadId, new Date(through));
  },

  async markThreadUnread(id: string, threadId: string): Promise<void> {
    await coreClient.postMailboxThreadUnread(id, threadId);
  },

  /** The roster, or null for anyone who does not manage the Mailbox. */
  members(id: string): Promise<MailboxMember[] | null> {
    return unlessGone(coreClient.getMailboxMembers(id));
  },

  async setMember(
    id: string,
    userId: string,
    access: MailboxMember["access"],
  ): Promise<void> {
    await coreClient.putMailboxMember(id, userId, access);
  },

  async removeMember(id: string, userId: string): Promise<void> {
    await coreClient.deleteMailboxMember(id, userId);
  },

  async setSharedWithEveryone(id: string, shared: boolean): Promise<void> {
    await coreClient.patchMailbox(id, shared);
  },

  async setNewMailAlerts(id: string, enabled: boolean): Promise<void> {
    await coreClient.putMailboxNotifications(id, enabled);
  },
};
