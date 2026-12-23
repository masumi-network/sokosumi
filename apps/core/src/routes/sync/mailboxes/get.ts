import type { Hono } from "hono";

import { reportUnfinishedMailboxCloses } from "@/services/mailbox-close.service";
import { reportStaleMailboxClaims } from "@/services/mailbox-create.service";

import { handleSyncRequest } from "../handler.js";

const MAILBOXES_SYNC_LOCK_KEY = "mailboxes-sync";

export default function mount(app: Hono) {
  app.get("/mailboxes", async (c) => {
    return await handleSyncRequest(
      c,
      MAILBOXES_SYNC_LOCK_KEY,
      async (context) => {
        context.log.set({
          result: {
            ...(await reportStaleMailboxClaims()),
            ...(await reportUnfinishedMailboxCloses()),
          },
        });
      },
      { errorDetail: "safe-fields" },
    );
  });
}
