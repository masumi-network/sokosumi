import { hkdfSync } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";

import { getEnv } from "@/config/env";

/** Derived, so it opens nothing else, and no other Mailbox's cursors. */
const key = (mailboxId: string) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      getEnv().BETTER_AUTH_SECRET,
      "sokosumi",
      `mailbox-search-cursor-v1:${mailboxId}`,
      32,
    ),
  ).toString("hex");

/**
 * A search can stop at a thread the caller may not know of, so its cursor
 * hides the thread's id instead of naming it.
 */
export const sealSearchCursor = (mailboxId: string, threadId: string) =>
  symmetricEncrypt({ key: key(mailboxId), data: threadId });

/** Null for anything {@link sealSearchCursor} did not make for this Mailbox. */
export const openSearchCursor = (mailboxId: string, cursor: string) =>
  symmetricDecrypt({ key: key(mailboxId), data: cursor }).catch(() => null);
