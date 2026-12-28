import { cmoWriteOwnerEmailInputSchema } from "@sokosumi/soko-bot";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";

/**
 * `write_owner_email` (cmo-v40): the email a recovery turn writes to the
 * founder. A refusal goes back to Cuso with its reason; a dropped email
 * ends the turn's work.
 */
export async function writeOwnerEmail(
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<unknown> {
  const draft = cmoWriteOwnerEmailInputSchema.parse(input.input);
  const { sendOwnerEmail } = await import("@/services/cuso-email-asks.service");
  const outcome = await sendOwnerEmail({
    turnId: authorized.turn.id,
    sokoBotId: authorized.turn.sokoBotId,
    draft,
  });
  if (outcome.kind === "refused")
    throw new SokoBotRuntimeValidationError(outcome.reason);
  if (outcome.kind === "dropped")
    return {
      sent: false,
      note: "Core did not send this email. Do not write it again; answer with one short line that no email went out.",
    };
  return { sent: true };
}
