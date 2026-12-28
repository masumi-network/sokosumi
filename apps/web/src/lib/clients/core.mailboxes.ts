import {
  type AdminMailboxCheckBody,
  type AdminMailboxConnectBody,
  type AdminMailboxCreateBody,
  checkAdminMailbox as coreCheckAdminMailbox,
  closeAdminMailbox as coreCloseAdminMailbox,
  connectAdminMailbox as coreConnectAdminMailbox,
  createAdminMailbox as coreCreateAdminMailbox,
  deleteMailboxesByIdDraftsByDraftId as coreDeleteMailboxDraft,
  deleteMailboxesByIdMembersByUserId as coreDeleteMailboxesByIdMembersByUserId,
  deleteMailboxesByIdThreadsByThreadIdNotesByNoteId as coreDeleteMailboxThreadNote,
  disconnectAdminMailbox as coreDisconnectAdminMailbox,
  getMailboxesByIdDraftsByDraftId as coreGetMailboxDraft,
  getMailboxesByIdDrafts as coreGetMailboxDrafts,
  getMailboxesByIdThreadsByThreadIdEmailsByEmailIdHtml as coreGetMailboxEmailHtml,
  getMailboxes as coreGetMailboxes,
  getMailboxesAvailability as coreGetMailboxesAvailability,
  getMailboxesByIdAssignees as coreGetMailboxesByIdAssignees,
  getMailboxesByIdMembers as coreGetMailboxesByIdMembers,
  getMailboxesByIdThreads as coreGetMailboxesByIdThreads,
  getMailboxesByIdThreadsByThreadId as coreGetMailboxesByIdThreadsByThreadId,
  getMailboxesByIdThreadsByThreadIdEmailsByEmailIdReplyTarget as coreGetMailboxReplyTarget,
  listAdminMailboxes as coreListAdminMailboxes,
  listAdminMailboxInboxes as coreListAdminMailboxInboxes,
  patchMailboxesById as corePatchMailboxesById,
  patchMailboxesByIdThreadsByThreadId as corePatchMailboxThread,
  postMailboxesByIdDraftsByDraftIdTakeOver as corePostMailboxDraftTakeOver,
  postMailboxesByIdEmails as corePostMailboxEmail,
  postMailboxesByIdThreadsByThreadIdEmailsByEmailIdForward as corePostMailboxForward,
  postMailboxesByIdThreadsByThreadIdReply as corePostMailboxReply,
  postMailboxesByIdThreadsByThreadIdNotes as corePostMailboxThreadNote,
  postMailboxesByIdThreadsByThreadIdRead as corePostMailboxThreadRead,
  postMailboxesByIdThreadsByThreadIdUnread as corePostMailboxThreadUnread,
  putMailboxesByIdDraftsByDraftId as corePutMailboxDraft,
  putMailboxesByIdMembersByUserId as corePutMailboxesByIdMembersByUserId,
  putMailboxesByIdNotifications as corePutMailboxNotifications,
  type MailboxMember,
  type MailboxThread,
  type PatchMailboxThread,
  type PostMailboxEmail,
  type PostMailboxForward,
  type PostMailboxReply,
  type PostMailboxThreadNote,
  type PutMailboxDraft,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/**
 * With files the message travels as a form; without, as JSON, which is all the
 * generated operation knows.
 */
function withFiles(files: File[] | undefined) {
  if (!files?.length) return {};
  return {
    // `fetch` names the form's boundary itself.
    headers: { "Content-Type": null },
    bodySerializer: (message: unknown) => {
      const form = new FormData();
      form.set("message", JSON.stringify(message));
      for (const file of files) form.append("files", file);
      return form;
    },
  };
}

/** Where a thread can be moved, besides the inbox. */
export type MailboxFolder = NonNullable<MailboxThread["folder"]>;

/** What the thread list can show; `open` is the inbox. */
export type MailboxView = "open" | "mine" | "done" | "sent" | MailboxFolder;

/** Shared Mailboxes and their rosters (ADR 0098). Every response is `no-store`. */
export function createMailboxesClient(getClient: GetCoreClient) {
  return {
    listAdminMailboxInboxes() {
      return executeCoreOperation(
        getClient,
        (client) => coreListAdminMailboxInboxes({ client, cache: "no-store" }),
        "Failed to list inboxes",
      );
    },
    checkAdminMailbox(body: AdminMailboxCheckBody) {
      return executeCoreOperation(
        getClient,
        (client) => coreCheckAdminMailbox({ client, body, cache: "no-store" }),
        "Failed to check the inbox",
      );
    },
    connectAdminMailbox(body: AdminMailboxConnectBody) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreConnectAdminMailbox({ client, body, cache: "no-store" }),
        "Failed to connect the inbox",
      );
    },
    createAdminMailbox(body: AdminMailboxCreateBody) {
      return executeCoreOperation(
        getClient,
        (client) => coreCreateAdminMailbox({ client, body, cache: "no-store" }),
        "Failed to create the Mailbox",
      );
    },
    listAdminMailboxes() {
      return executeCoreOperation(
        getClient,
        (client) => coreListAdminMailboxes({ client, cache: "no-store" }),
        "Failed to list Mailboxes",
      );
    },
    disconnectAdminMailbox(id: string, reason: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreDisconnectAdminMailbox({
            client,
            path: { id },
            body: { reason },
            cache: "no-store",
          }),
        "Failed to disconnect the Mailbox",
      );
    },
    closeAdminMailbox(id: string, reason: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreCloseAdminMailbox({
            client,
            path: { id },
            body: { reason },
            cache: "no-store",
          }),
        "Failed to close the Mailbox",
      );
    },
    getMailboxesAvailability() {
      return executeCoreOperation(
        getClient,
        (client) => coreGetMailboxesAvailability({ client, cache: "no-store" }),
        "Failed to read Mailbox availability",
      );
    },
    getMailboxes() {
      return executeCoreOperation(
        getClient,
        (client) => coreGetMailboxes({ client, cache: "no-store" }),
        "Failed to load Mailboxes",
      );
    },
    getMailboxThreads(id: string, view: MailboxView, cursor?: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdThreads({
            client,
            path: { id },
            query:
              view === "open" || view === "mine" || view === "done"
                ? { cursor, view }
                : { cursor, folder: view },
            cache: "no-store",
          }),
        "Failed to load Mailbox threads",
      );
    },
    searchMailboxThreads(id: string, q: string, cursor?: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdThreads({
            client,
            path: { id },
            query: { q, cursor },
            cache: "no-store",
          }),
        "Failed to search the Mailbox",
      );
    },
    getMailboxThread(id: string, threadId: string, cursor?: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdThreadsByThreadId({
            client,
            path: { id, threadId },
            query: cursor ? { cursor } : undefined,
            cache: "no-store",
          }),
        "Failed to load Mailbox thread",
      );
    },
    getMailboxEmailHtml(id: string, threadId: string, emailId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxEmailHtml({
            client,
            path: { id, threadId, emailId },
            cache: "no-store",
          }),
        "Failed to load the formatted email",
      );
    },
    getMailboxAssignees(id: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdAssignees({
            client,
            path: { id },
            cache: "no-store",
          }),
        "Failed to load who a thread can be assigned to",
      );
    },
    patchMailboxThread(id: string, threadId: string, body: PatchMailboxThread) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePatchMailboxThread({
            client,
            path: { id, threadId },
            body,
            cache: "no-store",
          }),
        "Failed to change the thread",
      );
    },
    postMailboxThreadRead(id: string, threadId: string, through: Date) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxThreadRead({
            client,
            path: { id, threadId },
            body: { through },
            cache: "no-store",
          }),
        "Failed to mark the thread read",
      );
    },
    postMailboxThreadUnread(id: string, threadId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxThreadUnread({
            client,
            path: { id, threadId },
            cache: "no-store",
          }),
        "Failed to mark the thread unread",
      );
    },
    postMailboxThreadNote(
      id: string,
      threadId: string,
      body: PostMailboxThreadNote,
    ) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxThreadNote({
            client,
            path: { id, threadId },
            body,
            cache: "no-store",
          }),
        "Failed to save the internal note",
      );
    },
    deleteMailboxThreadNote(id: string, threadId: string, noteId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreDeleteMailboxThreadNote({
            client,
            path: { id, threadId, noteId },
            cache: "no-store",
          }),
        "Failed to delete the internal note",
      );
    },
    getMailboxReplyTarget(id: string, threadId: string, emailId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxReplyTarget({
            client,
            path: { id, threadId, emailId },
            cache: "no-store",
          }),
        "Failed to load who the reply goes to",
      );
    },
    postMailboxReply(
      id: string,
      threadId: string,
      body: PostMailboxReply,
      files?: File[],
    ) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxReply({
            client,
            path: { id, threadId },
            body,
            ...withFiles(files),
            cache: "no-store",
          }),
        "Failed to send the reply",
      );
    },
    getMailboxDrafts(id: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxDrafts({ client, path: { id }, cache: "no-store" }),
        "Failed to get the drafts",
      );
    },
    getMailboxDraft(id: string, draftId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxDraft({
            client,
            path: { id, draftId },
            cache: "no-store",
          }),
        "Failed to get the draft",
      );
    },
    putMailboxDraft(
      id: string,
      draftId: string,
      body: PutMailboxDraft,
      files?: File[],
    ) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePutMailboxDraft({
            client,
            path: { id, draftId },
            body,
            ...withFiles(files),
            cache: "no-store",
          }),
        "Failed to save the draft",
      );
    },
    postMailboxDraftTakeOver(id: string, draftId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxDraftTakeOver({
            client,
            path: { id, draftId },
            cache: "no-store",
          }),
        "Failed to take over the draft",
      );
    },
    deleteMailboxDraft(id: string, draftId: string, revision: number) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreDeleteMailboxDraft({
            client,
            path: { id, draftId },
            query: { revision },
            cache: "no-store",
          }),
        "Failed to discard the draft",
      );
    },
    postMailboxEmail(id: string, body: PostMailboxEmail, files?: File[]) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxEmail({
            client,
            path: { id },
            body,
            ...withFiles(files),
            cache: "no-store",
          }),
        "Failed to send the email",
      );
    },
    postMailboxForward(
      id: string,
      threadId: string,
      emailId: string,
      body: PostMailboxForward,
    ) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostMailboxForward({
            client,
            path: { id, threadId, emailId },
            body,
            cache: "no-store",
          }),
        "Failed to forward the email",
      );
    },
    patchMailbox(id: string, sharedWithEveryone: boolean) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePatchMailboxesById({
            client,
            path: { id },
            body: { sharedWithEveryone },
            cache: "no-store",
          }),
        "Failed to change Mailbox sharing",
      );
    },
    putMailboxNotifications(id: string, newMailAlerts: boolean) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePutMailboxNotifications({
            client,
            path: { id },
            body: { newMailAlerts },
            cache: "no-store",
          }),
        "Failed to change new mail alerts",
      );
    },
    getMailboxMembers(id: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdMembers({
            client,
            path: { id },
            cache: "no-store",
          }),
        "Failed to load Mailbox members",
      );
    },
    putMailboxMember(
      id: string,
      userId: string,
      access: MailboxMember["access"],
    ) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePutMailboxesByIdMembersByUserId({
            client,
            path: { id, userId },
            body: { access },
            cache: "no-store",
          }),
        "Failed to save Mailbox member",
      );
    },
    deleteMailboxMember(id: string, userId: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreDeleteMailboxesByIdMembersByUserId({
            client,
            path: { id, userId },
            cache: "no-store",
          }),
        "Failed to remove Mailbox member",
      );
    },
  };
}
