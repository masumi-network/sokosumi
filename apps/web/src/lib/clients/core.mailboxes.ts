import {
  getMailboxes as coreGetMailboxes,
  getMailboxesAvailability as coreGetMailboxesAvailability,
  getMailboxesByIdThreads as coreGetMailboxesByIdThreads,
  getMailboxesByIdThreadsByThreadId as coreGetMailboxesByIdThreadsByThreadId,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Shared Mailboxes, read-only (ADR 0098). Every response is `no-store`. */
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
  };
}
