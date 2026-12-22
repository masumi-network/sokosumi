import prisma from "@/lib/db/prisma";
import type { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { chooseReferences } from "./choose";
import { directReference } from "./direct";
import { MAX_REFERENCE_SECONDS } from "./direction";
import { type ReferenceBrief, rankReferences } from "./selection";

export async function resolveShortVideoReference(
  input: ReferenceBrief & {
    music: boolean;
    signal: AbortSignal;
    ledger: CreativeBudgetLedger;
  },
) {
  const rows = await prisma.cmoVideoFormat.findMany({
    where: {
      enabled: true,
      status: "READY",
      aspectRatio: { not: null },
      needsPresenter: input.presenter,
      durationSec: { gt: 0, lte: MAX_REFERENCE_SECONDS },
    },
    orderBy: { id: "desc" },
    take: 100,
    select: {
      id: true,
      enabled: true,
      status: true,
      aspectRatio: true,
      needsPresenter: true,
      kinds: true,
      durationSec: true,
      cutTimes: true,
      card: true,
      soundCard: true,
    },
  });
  const [ref] = await chooseReferences(
    rankReferences(rows, input),
    input,
    input.ledger,
    input.signal,
  );
  if (!ref || input.signal.aborted) return null;
  return {
    reference: directReference(ref, input.music),
    closing: ref.closing,
    music: {
      id: ref.id,
      durationSec: ref.durationSec,
      cutTimes: ref.cutTimes,
      soundCard: ref.soundCard,
      accents: ref.direction?.accents ?? [],
    },
  };
}
