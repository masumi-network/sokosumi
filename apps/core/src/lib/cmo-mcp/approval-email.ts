import { HTTPException } from "hono/http-exception";

import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { cmoEmailFrom } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";

import {
  APPROVAL_LINK_TTL_MS,
  type CreateCmoApprovalLinkInput,
  createCmoHumanApprovalLink,
} from "./callbacks";
import { checkCmoMcpRateLimit } from "./rate-limit";

const MAX_APPROVAL_EMAILS_PER_HOUR = 60;

/**
 * Emails a human approval link to the owner's account address. The agent that
 * asked learns only that it was sent and when it expires: whoever holds the
 * link can approve (ADR 0077).
 */
export async function emailCmoHumanApprovalLink(
  input: CreateCmoApprovalLinkInput,
  businessName: string,
): Promise<{ expiresAt: string }> {
  const limit = await checkCmoMcpRateLimit({
    key: `cmo_mcp:approval_email:${input.userId}`,
    max: MAX_APPROVAL_EMAILS_PER_HOUR,
    windowSeconds: 3_600,
  });
  if (limit.unavailable) {
    throw new HTTPException(503, {
      message:
        "Approval emails are unavailable right now. Please try again shortly.",
    });
  }
  if (!limit.allowed) {
    throw new HTTPException(429, {
      message: `Too many approval emails this hour. Try again in ${limit.retryAfterSeconds} seconds, or ask the owner to approve on app.cmo.xyz.`,
    });
  }

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { email: true, name: true },
  });
  if (!user) {
    throw new HTTPException(404, { message: "Account not found." });
  }

  const link = await createCmoHumanApprovalLink(input);
  const { renderCmoApprovalRequestEmail } = await import("@sokosumi/email");
  const rendered = await renderCmoApprovalRequestEmail({
    actionUrl: link.approvalUrl,
    businessName,
    expiresInMinutes: APPROVAL_LINK_TTL_MS / 60_000,
    item: input.action,
    locale: "en",
    recipientName: user.name,
  });
  await sendEmail({
    from: cmoEmailFrom(getEnv()),
    to: user.email,
    tag: "cmo-approval-request",
    subject: rendered.subject,
    html: rendered.html,
    headers: { "Auto-Submitted": "auto-generated" },
  });
  return { expiresAt: link.expiresAt };
}
