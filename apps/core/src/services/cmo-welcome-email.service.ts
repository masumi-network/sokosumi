import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { cmoFounderEmailFrom, cusoEmailConfig } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

/** The one `cusoEmailThread` row per person that records the welcome. */
const WELCOME_ASK_KEY = "welcome";

/**
 * How far back a sweep looks. The sync runs every ten minutes, so this only
 * covers a run that was missed. Kept short so an older sign-up, such as one
 * whose origin was corrected to `cmo` later, never gets a late welcome.
 */
const WELCOME_WINDOW_MS = 6 * 60 * 60_000;

export interface CmoWelcomeEmailsResult {
  sent: number;
  failed: number;
}

/**
 * Patrick's welcome (docs/features/cmo-recovery-emails.md): the first email
 * of the sequence, to a person who just signed up through CMO, from his own
 * address. Sent once per person, at any hour; A follows two hours later if
 * they have not hired.
 */
export async function sendCmoWelcomeEmails(options: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<CmoWelcomeEmailsResult> {
  const result: CmoWelcomeEmailsResult = { sent: 0, failed: 0 };
  const config = cusoEmailConfig(getEnv());
  if (!config) return result;
  const from = cmoFounderEmailFrom(config);
  const now = options.now ?? new Date();
  const signUps = await prisma.signUpContext.findMany({
    where: {
      origin: "cmo",
      createdAt: { gte: new Date(now.getTime() - WELCOME_WINDOW_MS) },
      user: {
        emailVerified: true,
        // The welcome opens the sequence: never after A. A sign-up whose
        // origin was corrected to `cmo` can get A first, from the Core that
        // was live while the migration ran.
        cusoEmailThreads: {
          none: {
            OR: [
              { askKey: WELCOME_ASK_KEY },
              { askKey: { startsWith: "recovery:" } },
            ],
          },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { user: { select: { id: true, email: true } } },
  });
  for (const { user } of signUps) {
    if (!options.shouldContinue()) break;
    try {
      if (await welcome(user, from)) result.sent += 1;
    } catch (error) {
      result.failed += 1;
      emitCoreWarning(
        {
          operation: "cmo_welcome_email",
          cusoEmail: { userId: user.id },
        },
        {
          message: "Could not send Patrick's welcome email",
          why: "Sending the email failed",
          fix: "The next Cuso email sync tries again while the sign-up is recent.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return result;
}

async function welcome(
  user: { id: string; email: string },
  from: string,
): Promise<boolean> {
  const { renderCmoWelcomeEmail } = await import("@sokosumi/email");
  let rowId: string;
  try {
    ({ id: rowId } = await prisma.cusoEmailThread.create({
      data: { userId: user.id, state: "NO_REPLY", askKey: WELCOME_ASK_KEY },
      select: { id: true },
    }));
  } catch (error) {
    // Another sweep claimed it first.
    if (isPrismaUniqueViolation(error)) return false;
    throw error;
  }
  try {
    const rendered = await renderCmoWelcomeEmail({ locale: "en" });
    const { id } = await sendEmail({
      from,
      to: user.email,
      tag: "cmo-welcome",
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      // Keyed on the person: a lost answer from Resend never sends it twice.
      idempotencyKey: `cmo-welcome:${user.id}`,
    });
    await prisma.cusoEmailThread.update({
      where: { id: rowId },
      data: { askEmailId: id },
    });
  } catch (error) {
    // The row stands for a sent welcome: left behind, it would stop every
    // later sweep from sending one.
    await prisma.cusoEmailThread
      .delete({ where: { id: rowId } })
      .catch(() => undefined);
    throw error;
  }
  return true;
}
