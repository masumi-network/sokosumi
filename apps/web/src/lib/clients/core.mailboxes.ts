import {
  type AdminMailboxCheckBody,
  type AdminMailboxConnectBody,
  checkAdminMailbox as coreCheckAdminMailbox,
  connectAdminMailbox as coreConnectAdminMailbox,
  getMailboxes as coreGetMailboxes,
  getMailboxesAvailability as coreGetMailboxesAvailability,
  getMailboxesByIdThreads as coreGetMailboxesByIdThreads,
  getMailboxesByIdThreadsByThreadId as coreGetMailboxesByIdThreadsByThreadId,
  listAdminMailboxInboxes as coreListAdminMailboxInboxes,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Shared Mailboxes (ADR 0098). Every response is `no-store`. */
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
  };
}
