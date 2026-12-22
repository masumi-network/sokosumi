import type { CmoVideoFormat } from "@sokosumi/database";

import { afterResponse } from "@/helpers/after-response";
import { badRequest, conflict, notFound } from "@/helpers/error";
import {
  isPrismaRecordNotFoundError,
  isPrismaUniqueViolation,
} from "@/helpers/prisma";
import { analyzeReferenceVideo } from "@/lib/cmo-video-format/analyze";
import {
  deleteExamples,
  type StoredExamples,
  storedExamples,
  storeExamples,
} from "@/lib/cmo-video-format/examples";
import {
  downloadReferenceVideo,
  parseXStatusLink,
  ReferenceVideoError,
} from "@/lib/cmo-video-format/source";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import {
  type AdminCmoVideoFormat,
  CMO_VIDEO_FORMAT_KINDS,
  cmoVideoFormatCardSchema,
  cmoVideoSoundCardSchema,
} from "@/schemas/admin-cmo-video-format.schema";

const LIST_LIMIT = 100;
/** An analysis still marked running after this long died with its function. */
const STALE_ANALYSIS_MS = 10 * 60_000;
const TITLE_MAX = 60;
const ERROR_MAX = 300;

type Kind = (typeof CMO_VIDEO_FORMAT_KINDS)[number];
const KINDS = new Set<string>(CMO_VIDEO_FORMAT_KINDS);

function isKind(value: string): value is Kind {
  return KINDS.has(value);
}

function toCutTimes(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "number")
    ? value
    : null;
}

export function toAdminCmoVideoFormat(
  row: CmoVideoFormat,
): AdminCmoVideoFormat {
  const card = cmoVideoFormatCardSchema.safeParse(row.card);
  const soundCard = cmoVideoSoundCardSchema.safeParse(row.soundCard);
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdById: row.createdById,
    sourceUrl: row.sourceUrl,
    title: row.title,
    kinds: row.kinds.filter(isKind),
    needsPresenter: row.needsPresenter,
    aspectRatio: row.aspectRatio,
    durationSec: row.durationSec,
    cutTimes: toCutTimes(row.cutTimes),
    card: card.success ? card.data : null,
    soundCard: soundCard.success ? soundCard.data : null,
    status: row.status,
    error: row.error,
    enabled: row.enabled,
  };
}

export function titleFromSummary(summary: string): string {
  const sentence = (summary.trim().split(/(?<=[.!?])\s/)[0] ?? "").replace(
    /[.!?]$/,
    "",
  );
  if (sentence.length <= TITLE_MAX) return sentence;
  const cut = sentence.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function failureMessage(error: unknown): string {
  const message =
    error instanceof ReferenceVideoError
      ? error.message
      : `Analysis failed: ${error instanceof Error ? error.message : String(error)}`;
  return message.length > ERROR_MAX
    ? `${message.slice(0, ERROR_MAX - 1)}…`
    : message;
}

export async function listCmoVideoFormats(): Promise<AdminCmoVideoFormat[]> {
  const rows = await prisma.cmoVideoFormat.findMany({
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
  });
  return rows.map(toAdminCmoVideoFormat);
}

/**
 * Adds a reference video by its link. A link already in the library returns
 * its row with `created: false`, and no new analysis starts.
 */
export async function createCmoVideoFormat(
  input: { url: string; kinds?: Kind[]; needsPresenter?: boolean },
  createdById: string,
): Promise<{ row: CmoVideoFormat; created: boolean }> {
  const link = parseXStatusLink(input.url);
  if (!link)
    throw badRequest("Only X links for now. Paste the link of an X post.");
  const existing = await prisma.cmoVideoFormat.findUnique({
    where: { sourceUrl: link.canonicalUrl },
  });
  if (existing) return { row: existing, created: false };
  try {
    const row = await prisma.cmoVideoFormat.create({
      data: {
        createdById,
        sourceUrl: link.canonicalUrl,
        kinds: [...new Set(input.kinds ?? [])],
        needsPresenter: input.needsPresenter ?? false,
      },
    });
    return { row, created: true };
  } catch (error) {
    if (!isPrismaUniqueViolation(error)) throw error;
    const raced = await prisma.cmoVideoFormat.findUnique({
      where: { sourceUrl: link.canonicalUrl },
    });
    if (!raced) throw error;
    return { row: raced, created: false };
  }
}

export async function updateCmoVideoFormat(
  id: string,
  input: {
    title?: string;
    kinds?: Kind[];
    needsPresenter?: boolean;
    enabled?: boolean;
  },
): Promise<CmoVideoFormat> {
  const { count } = await prisma.cmoVideoFormat.updateMany({
    where: { id },
    data: {
      title: input.title,
      kinds: input.kinds ? [...new Set(input.kinds)] : undefined,
      needsPresenter: input.needsPresenter,
      enabled: input.enabled,
    },
  });
  if (count === 0) throw notFound("Video format not found");
  const row = await prisma.cmoVideoFormat.findUnique({ where: { id } });
  if (!row) throw notFound("Video format not found");
  return row;
}

/** Marks a failed (or stuck) analysis as running again; the caller starts it. */
export async function restartCmoVideoFormatAnalysis(
  id: string,
  now: Date = new Date(),
): Promise<CmoVideoFormat> {
  const { count } = await prisma.cmoVideoFormat.updateMany({
    where: {
      id,
      OR: [
        { status: "FAILED" },
        {
          status: "ANALYZING",
          updatedAt: { lt: new Date(now.getTime() - STALE_ANALYSIS_MS) },
        },
      ],
    },
    data: { status: "ANALYZING", error: null },
  });
  const row = await prisma.cmoVideoFormat.findUnique({ where: { id } });
  if (!row) throw notFound("Video format not found");
  if (count === 0)
    throw conflict(
      row.status === "READY"
        ? "This format is already analyzed."
        : "The analysis is still running.",
    );
  return row;
}

export async function deleteCmoVideoFormat(id: string): Promise<void> {
  const row = await prisma.cmoVideoFormat
    .delete({
      where: { id },
      select: { card: true },
    })
    .catch((error: unknown) => {
      if (isPrismaRecordNotFoundError(error))
        throw notFound("Video format not found");
      throw error;
    });
  const examples = storedExamples(row.card);
  if (examples) afterResponse(() => deleteExamples(id, examples));
}

/**
 * Downloads and analyzes one format's video, then stores READY with its
 * cards or FAILED with a short reason. A row deleted meanwhile is left alone.
 */
export async function runCmoVideoFormatAnalysis(id: string): Promise<void> {
  const row = await prisma.cmoVideoFormat.findUnique({
    where: { id },
    select: { sourceUrl: true, status: true },
  });
  if (row?.status !== "ANALYZING") return;
  let pending: StoredExamples | undefined;
  try {
    const mp4 = await downloadReferenceVideo(row.sourceUrl);
    const analysis = await analyzeReferenceVideo(mp4);
    if (analysis.frames)
      pending = await storeExamples(
        id,
        analysis.card.referenceSha256,
        analysis.frames,
      );
    const { count } = await prisma.cmoVideoFormat.updateMany({
      where: { id, status: "ANALYZING" },
      data: {
        status: "READY",
        error: null,
        aspectRatio: analysis.aspectRatio,
        durationSec: analysis.durationSec,
        cutTimes: analysis.cutTimes,
        card: pending ? { ...analysis.card, examples: pending } : analysis.card,
        soundCard: analysis.soundCard,
      },
    });
    if (count === 0) {
      if (pending) await deleteExamples(id, pending);
      return;
    }
    pending = undefined;
    await prisma.cmoVideoFormat.updateMany({
      where: { id, title: "" },
      data: {
        title: titleFromSummary(
          analysis.card.name.trim() || analysis.card.summary,
        ),
      },
    });
  } catch (error) {
    if (pending) {
      // A lost response can mean a successful write. Never discard the winner.
      const current = await prisma.cmoVideoFormat
        .findUnique({
          where: { id },
          select: { card: true },
        })
        .catch(() => undefined);
      if (
        current !== undefined &&
        storedExamples(current?.card)?.objectId !== pending.objectId
      )
        await deleteExamples(id, pending);
    }
    emitCoreWarning(
      { cmoVideoFormatId: id },
      {
        message: "CMO video format analysis failed",
        why: "Downloading or analyzing the reference video failed.",
        fix: "Retry from the admin Video formats page, or try another video.",
        cause: error,
      },
    );
    await prisma.cmoVideoFormat.updateMany({
      where: { id, status: "ANALYZING" },
      data: { status: "FAILED", error: failureMessage(error) },
    });
  }
}
