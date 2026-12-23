import "server-only";

import type {
  AdminMailboxCheck,
  AdminMailboxCheckBody,
  AdminMailboxClosed,
  AdminMailboxConnectBody,
  AdminMailboxCreateBody,
  AdminMailboxCreated,
  AdminMailboxInboxList,
  AdminMailboxList,
} from "@sokosumi/core-client";
import { unstable_rethrow } from "next/navigation";

import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";

/** `off`: the Mailbox gate is closed. `unavailable`: Core or Resend failed. */
export type AdminMailboxRead<T> =
  | { status: "found"; value: T }
  | { status: "off" }
  | { status: "unavailable" };

async function read<T>(
  load: () => Promise<{ data: T }>,
): Promise<AdminMailboxRead<T>> {
  try {
    return { status: "found", value: (await load()).data };
  } catch (error) {
    // A sign-in redirect from the Core client still leaves the page.
    unstable_rethrow(error);
    return error instanceof CoreApiRequestError && error.status === 404
      ? { status: "off" }
      : { status: "unavailable" };
  }
}

export const adminMailboxService = {
  inboxes(): Promise<AdminMailboxRead<AdminMailboxInboxList>> {
    return read(() => coreClient.listAdminMailboxInboxes());
  },

  /** Reads no Resend, so a Mailbox can be disconnected while Resend is down. */
  connected(): Promise<AdminMailboxRead<AdminMailboxList>> {
    return read(() => coreClient.listAdminMailboxes());
  },

  async check(body: AdminMailboxCheckBody): Promise<AdminMailboxCheck> {
    return (await coreClient.checkAdminMailbox(body)).data;
  },

  async connect(body: AdminMailboxConnectBody): Promise<void> {
    await coreClient.connectAdminMailbox(body);
  },

  async create(body: AdminMailboxCreateBody): Promise<AdminMailboxCreated> {
    return (await coreClient.createAdminMailbox(body)).data;
  },

  async disconnect(id: string, reason: string): Promise<void> {
    await coreClient.disconnectAdminMailbox(id, reason);
  },

  async close(id: string, reason: string): Promise<AdminMailboxClosed> {
    return (await coreClient.closeAdminMailbox(id, reason)).data;
  },
};
