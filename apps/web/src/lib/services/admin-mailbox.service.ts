import "server-only";

import type {
  AdminMailboxCheck,
  AdminMailboxCheckBody,
  AdminMailboxConnectBody,
  AdminMailboxInboxList,
} from "@sokosumi/core-client";
import { unstable_rethrow } from "next/navigation";

import { CoreApiRequestError, coreClient } from "@/lib/clients/core.client";

/** `off`: the Mailbox gate is closed. `unavailable`: Core or Resend failed. */
export type ConnectableInboxes =
  | { status: "found"; inboxes: AdminMailboxInboxList }
  | { status: "off" }
  | { status: "unavailable" };

export const adminMailboxService = {
  async inboxes(): Promise<ConnectableInboxes> {
    try {
      const { data } = await coreClient.listAdminMailboxInboxes();
      return { status: "found", inboxes: data };
    } catch (error) {
      // A sign-in redirect from the Core client still leaves the page.
      unstable_rethrow(error);
      return error instanceof CoreApiRequestError && error.status === 404
        ? { status: "off" }
        : { status: "unavailable" };
    }
  },

  async check(body: AdminMailboxCheckBody): Promise<AdminMailboxCheck> {
    return (await coreClient.checkAdminMailbox(body)).data;
  },

  async connect(body: AdminMailboxConnectBody): Promise<void> {
    await coreClient.connectAdminMailbox(body);
  },
};
