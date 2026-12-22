import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { tryTakeHeavySlot } from "@/lib/heavy-work";
import type { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { chooseReferences } from "./choose";
import { directReference } from "./direct";
import { MAX_REFERENCE_SECONDS } from "./direction";
import { loadReferenceMaterial } from "./material";
import { type ReferenceBrief, rankReferences } from "./selection";

export async function resolveShortVideoReference(
  input: ReferenceBrief & {
    music: boolean;
    signal: AbortSignal;
    ledger: CreativeBudgetLedger;
  },
) {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(45_000)]);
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
      sourceUrl: true,
      aspectRatio: true,
      needsPresenter: true,
      kinds: true,
      durationSec: true,
      cutTimes: true,
      card: true,
      soundCard: true,
    },
  });
  const choices = await chooseReferences(
    rankReferences(rows, input),
    input,
    input.ledger,
    signal,
  );
  for (const ref of choices) {
    if (signal.aborted) break;
    const slot = tryTakeHeavySlot();
    if (!slot) return null;
    try {
      const material = await loadReferenceMaterial({
        sourceUrl: ref.sourceUrl,
        card: ref.rawCard,
        cutTimes: ref.source.cutTimes,
        durationSec: ref.source.durationSec,
        sampleCutTimes: ref.sampleCutTimes,
        signal,
      });
      return {
        reference: directReference(ref, material, input.music),
        closing: ref.closing,
        music: {
          id: ref.id,
          durationSec: ref.durationSec,
          cutTimes: ref.cutTimes,
          soundCard: ref.soundCard,
          accents: ref.direction?.accents ?? [],
        },
      };
    } catch {
      emitCoreWarning(
        { cmoVideoFormatId: ref.id },
        {
          message: "Skipped unavailable short video reference",
          why: "The source could not be verified and sampled within the time budget.",
          fix: "Check the original post and the stored cut times.",
        },
      );
    } finally {
      slot.release();
    }
  }
  return null;
}
