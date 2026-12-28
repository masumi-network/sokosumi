import type { CusoFixedReplyEmailProps } from "@sokosumi/email";

import { replyInInboxThread } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { businessChoices, businessLabel } from "@/lib/cuso-email/choice";
import { cusoEmailConfig } from "@/lib/cuso-email/config";
import type { CusoFixedReplyKind } from "@/lib/cuso-email/limits";
import { listCusosForUser } from "@/services/cmo-cuso.service";
import { mayHireCusoEmail } from "@/services/cmo-hiring.service";

/**
 * The emails Core writes itself, with no turn of Cuso's (ADR 0093, SOKD-704):
 * "which business is this about?" (decision 4), and the refusals of
 * decisions 5 and 7. Each answers one inbound email, once.
 */
export type CusoFixedReply =
  | { kind: CusoFixedReplyKind }
  | { kind: "choose_business"; userId: string };

/** The inbound email a fixed reply answers, in Cuso's Resend Inbox. */
export interface CusoFixedReplyInbound {
  inboxId: string;
  threadId: string;
  emailId: string;
  /** The sender, checked by DKIM where it passed. */
  fromAddress: string;
}

/** What the email says, or null when the member has no Cuso left to list. */
async function replyProps(
  reply: CusoFixedReply,
  inbound: CusoFixedReplyInbound,
  appUrl: string,
): Promise<CusoFixedReplyEmailProps | null> {
  switch (reply.kind) {
    case "unknown_sender":
      return { appUrl, kind: "unknownSender" };
    case "unverified_mail":
      return { appUrl, kind: "unverifiedMail" };
    case "no_cuso":
      return {
        appUrl,
        kind: (await mayHireCusoEmail(inbound.fromAddress))
          ? "noCuso"
          : "inviteOnly",
      };
    case "choose_business": {
      const cusos = await listCusosForUser(reply.userId);
      if (cusos.length === 0) return null;
      return {
        appUrl,
        kind: "chooseBusiness",
        businesses: businessChoices(cusos).map(businessLabel),
      };
    }
  }
}

/**
 * Sends a fixed reply in the inbound email's Resend thread, marked as an
 * auto-reply (ADR 0094). Resend threads it and sets the subject; its answer
 * comes back to the same thread. The key is one per email, so a retry sends
 * it once. "suppressed" while the channel is off or the member has no Cuso
 * left to list. Throws when Resend refuses or does not answer.
 */
export async function sendCusoFixedReply(
  reply: CusoFixedReply,
  inbound: CusoFixedReplyInbound,
): Promise<"sent" | "suppressed"> {
  const env = getEnv();
  if (!cusoEmailConfig(env)) return "suppressed";
  const props = await replyProps(
    reply,
    inbound,
    new URL("/", env.CMO_APP_BASE_URL).toString(),
  );
  if (!props) return "suppressed";
  const { renderCusoFixedReplyEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoFixedReplyEmail(props);
  await replyInInboxThread({
    inboxId: inbound.inboxId,
    threadId: inbound.threadId,
    emailId: inbound.emailId,
    html: rendered.html,
    text: rendered.text,
    headers: {
      "Auto-Submitted": "auto-replied",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
    },
    idempotencyKey: `cuso-fixed-reply:${inbound.emailId}`,
  });
  return "sent";
}
