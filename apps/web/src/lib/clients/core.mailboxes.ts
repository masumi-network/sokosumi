import {
  deleteMailboxesByIdMembersByUserId as coreDeleteMailboxesByIdMembersByUserId,
  getMailboxes as coreGetMailboxes,
  getMailboxesAvailability as coreGetMailboxesAvailability,
  getMailboxesByIdMembers as coreGetMailboxesByIdMembers,
  getMailboxesByIdThreads as coreGetMailboxesByIdThreads,
  getMailboxesByIdThreadsByThreadId as coreGetMailboxesByIdThreadsByThreadId,
  patchMailboxesById as corePatchMailboxesById,
  putMailboxesByIdMembersByUserId as corePutMailboxesByIdMembersByUserId,
  type MailboxMember,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Shared Mailboxes and their rosters (ADR 0098). Every response is `no-store`. */
export function createMailboxesClient(getClient: GetCoreClient) {
  return {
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
    getMailboxThreads(id: string, cursor?: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetMailboxesByIdThreads({
            client,
            path: { id },
            query: cursor ? { cursor } : undefined,
            cache: "no-store",
          }),
        "Failed to load Mailbox threads",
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
