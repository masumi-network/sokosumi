import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";

/**
 * Why a question turn (route DIRECT_RESPONSE) may not make this x402 call,
 * or null. It buys one small piece of data to answer the question; a second
 * call or a large one needs the owner to ask for it.
 */
export async function questionTurnRefusal(
  turnId: string,
  toolCallId: string,
  maxCredits: number,
): Promise<string | null> {
  const row = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: { route: true },
  });
  if (row?.route !== "DIRECT_RESPONSE") return null;
  const ceiling = getEnv().SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS;
  if (maxCredits > ceiling) {
    return `To answer a question you may spend at most ${ceiling} credits on one x402 call; this asked for ${maxCredits}. Ask the owner first. Nothing was charged.`;
  }
  const prior = await prisma.sokoBotToolCall.count({
    where: {
      turnId,
      capability: { in: ["hire_agent", "call_x402_resource"] },
      // A refused call charged nothing; a retry with less may still buy.
      status: { not: "FAILED" },
      NOT: { toolCallId },
    },
  });
  return prior > 0
    ? "To answer a question you may make one x402 call per turn. Answer with what you have, and ask the owner before buying more. Nothing was charged."
    : null;
}
