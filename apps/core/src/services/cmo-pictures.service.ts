import { ProjectImageJobStatus } from "@sokosumi/database";
import { socialPostPlanningSchema } from "@sokosumi/soko-bot";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import prisma from "@/lib/db/prisma";
import {
  CmoNotFoundError,
  type CusoTarget,
  requireCuso,
} from "@/services/cmo-cuso.service";
import {
  CMO_STYLE_PASSED,
  CMO_STYLE_REJECTED,
} from "@/services/cmo-media-maker.service";
import { readAssetBytes } from "@/services/image-studio-assets.service";

/**
 * Every picture Cuso made for his month's posts, for the owner's Settings,
 * Pictures page: grouped by post, the one that went on it, the alternatives
 * that did not (each with the check's verdict) and the tries that failed.
 * Read from Core's own records: the month's image jobs (`cmo-media:` keys),
 * cmo-v11's picks, and the posts.
 */

const KEY_PREFIX = "cmo-media:";
/** Groups on one page, newest first: a month holds up to about 160 posts. */
const MAX_GROUPS = 600;
/** Longest edge of an alternative's preview. */
const PREVIEW_PX = 720;

export interface CmoPictureAlternative {
  jobId: string;
  model: string;
  /** passed, rejected (with why), failed (the model made nothing) or waiting. */
  verdict: "passed" | "rejected" | "failed" | "waiting";
  why: string | null;
  chosen: boolean;
  /** The preview's address on this API, for a finished picture. */
  hasImage: boolean;
  createdAt: string;
}

export interface CmoPictureGroup {
  postId: string;
  network: string;
  scheduledAt: string | null;
  headline: string | null;
  title: string | null;
  pictureKind: string | null;
  slot: number;
  /** The picture on the post, with its logo, as the network shows it. */
  postedUrl: string | null;
  /** Why the chosen one won; null before a pick or for one try at a time. */
  reason: string | null;
  alternatives: CmoPictureAlternative[];
}

/** A cmo-v11 alternative (p1–p5) or remake (r1), judged only by its check. */
const PICKER_ATTEMPT = /^[pr]\d/;

/**
 * The brand check's reasons, as the owner reads them: one plain phrase per
 * kind of miss, in a fixed order. The check's own sentences ("Bright
 * lime/yellow-green is a strong non-brand colour; the brand red #b8321f is
 * absent") stay stored for the remake; on the Pictures page they read as
 * developer notes.
 */
const PLAIN_REASONS: readonly [RegExp, string][] = [
  [/colou?r/i, "colours that aren't the brand's"],
  [/logo|wordmark/i, "the logo drawn wrong"],
  [
    /headline|cut off|truncat|covered|hidden|legib|contrast/i,
    "words cut off or hard to read",
  ],
  [
    /extra (word|mark)|not among the (allowed|given) lines|not asked for|barcode|badge|emblem/i,
    "extra words or marks",
  ],
  [/garbled|misspel|gibberish|fake (text|lettering)/i, "garbled lettering"],
  [/corner/i, "no room for the logo"],
  [
    /scene|screen|does not (match|show)|not shown/i,
    "not the scene it was asked for",
  ],
  [/cop(y|ied)|reference/i, "too close to its example"],
];

export function cmoPlainPictureReasons(problems: string): string {
  const found = PLAIN_REASONS.filter(([pattern]) => pattern.test(problems)).map(
    ([, plain]) => plain,
  );
  if (found.length === 0) return "It didn't pass the brand check.";
  const listed =
    found.length === 1
      ? found[0]!
      : `${found.slice(0, -1).join(", ")} and ${found.at(-1)}`;
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)}.`;
}

function verdictOf(
  job: { status: ProjectImageJobStatus; error: string | null },
  picker: boolean,
): Pick<CmoPictureAlternative, "verdict" | "why"> {
  // The model's own error is for us; "Failed to make" says it to the owner.
  if (job.status === ProjectImageJobStatus.FAILED)
    return { verdict: "failed", why: null };
  if (job.status !== ProjectImageJobStatus.SUCCEEDED)
    return { verdict: "waiting", why: null };
  if (job.error?.startsWith(CMO_STYLE_PASSED))
    return { verdict: "passed", why: null };
  if (job.error?.startsWith(CMO_STYLE_REJECTED))
    return {
      verdict: "rejected",
      why: cmoPlainPictureReasons(job.error.slice(CMO_STYLE_REJECTED.length)),
    };
  // A single try that finished and was not turned down went on the post.
  return picker
    ? { verdict: "waiting", why: null }
    : { verdict: "passed", why: null };
}

/** A model's name, from the endpoint the job ran on. */
function modelLabel(endpoint: string): string {
  if (endpoint.includes("muse-image")) return "Muse Image";
  if (endpoint.includes("mai-image")) return "MAI-Image 2.7";
  if (endpoint.includes("gpt-image")) return "GPT Image 2.6";
  if (endpoint.includes("seedream")) return "Seedream 5 Pro";
  if (endpoint.includes("nano-banana")) return "Nano Banana 2.1";
  return endpoint.split("/")[1] ?? endpoint;
}

/** The month in which a post goes out, as YYYY-MM (UTC). */
function monthOf(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 7) : null;
}

export interface CmoPictures {
  groups: CmoPictureGroup[];
  /** Every network and month with a picture, whatever the filters: the page's choices. */
  networks: string[];
  months: string[];
}

export async function listCmoPictures(
  input: CusoTarget & {
    network?: string;
    month?: string;
    chosenOnly?: boolean;
  },
): Promise<CmoPictures> {
  const cuso = await requireCuso(input);
  const jobs = await prisma.projectImageJob.findMany({
    where: {
      projectId: cuso.projectId,
      idempotencyKey: { startsWith: KEY_PREFIX },
      referenceLibraryIds: { isEmpty: false },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      idempotencyKey: true,
      model: true,
      status: true,
      error: true,
      createdAt: true,
      asset: { select: { id: true } },
    },
  });
  // One group per picture slot: strategy, piece, slot and visual.
  const groups = new Map<
    string,
    {
      strategyId: string;
      pieceId: string;
      slot: number;
      visualKey: string;
      jobs: typeof jobs;
    }
  >();
  for (const job of jobs) {
    const [, strategyId, pieceId, slot, step, visualKey] =
      job.idempotencyKey.split(":");
    if (!strategyId || !pieceId || step !== "image" || !visualKey) continue;
    const key = `${strategyId}:${pieceId}:${slot}:${visualKey}`;
    const group = groups.get(key) ?? {
      strategyId,
      pieceId,
      slot: Number(slot),
      visualKey,
      jobs: [],
    };
    group.jobs.push(job);
    groups.set(key, group);
  }
  const pieceIds = [
    ...new Set([...groups.values()].map((group) => group.pieceId)),
  ];
  const [posts, picks] = await Promise.all([
    prisma.socialPost.findMany({
      where: { id: { in: pieceIds }, projectId: cuso.projectId },
      select: {
        id: true,
        provider: true,
        scheduledAt: true,
        planning: true,
        media: true,
      },
    }),
    prisma.cmoPicturePick.findMany({
      where: { projectId: cuso.projectId },
      select: {
        marketingStrategyId: true,
        pieceId: true,
        slot: true,
        visualKey: true,
        chosenJobId: true,
        reason: true,
      },
    }),
  ]);
  const postById = new Map(posts.map((post) => [post.id, post]));
  const shown = [...groups.values()].flatMap((group) => {
    const post = postById.get(group.pieceId);
    return post ? [post] : [];
  });
  const networks = [...new Set(shown.map((post) => post.provider))].sort();
  const months = [
    ...new Set(shown.flatMap((post) => monthOf(post.scheduledAt) ?? [])),
  ].sort();
  const result: CmoPictureGroup[] = [];
  for (const group of groups.values()) {
    const post = postById.get(group.pieceId);
    // Only pictures of the month's posts: a piece that became a file or was
    // cancelled has no post to show them under.
    if (!post) continue;
    if (input.network && post.provider !== input.network) continue;
    if (input.month && monthOf(post.scheduledAt) !== input.month) continue;
    const pick = picks.find(
      (row) =>
        row.marketingStrategyId === group.strategyId &&
        row.pieceId === group.pieceId &&
        row.slot === group.slot &&
        row.visualKey === group.visualKey,
    );
    const picker = group.jobs.some((job) =>
      PICKER_ATTEMPT.test(job.idempotencyKey.split(":")[6] ?? ""),
    );
    // Before cmo-v11 a slot made one picture at a time: the last that finished
    // and was not turned down is on the post.
    const chosenJobId =
      pick?.chosenJobId ??
      (picker
        ? null
        : group.jobs.findLast(
            (job) => job.asset && verdictOf(job, false).verdict === "passed",
          )?.id) ??
      null;
    if (input.chosenOnly && !chosenJobId) continue;
    const planning = socialPostPlanningSchema.safeParse(post.planning);
    const media = parseSocialPostMedia(post.media, post.id);
    result.push({
      postId: post.id,
      network: post.provider,
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      headline: planning.success ? (planning.data.headline ?? null) : null,
      title: planning.success ? (planning.data.title ?? null) : null,
      pictureKind: planning.success
        ? (planning.data.pictureKind ?? null)
        : null,
      slot: group.slot,
      postedUrl: chosenJobId ? (media[group.slot]?.fileUrl ?? null) : null,
      reason: pick?.reason ?? null,
      alternatives: group.jobs.map((job) => ({
        jobId: job.id,
        model: modelLabel(job.model),
        ...verdictOf(job, picker),
        chosen: job.id === chosenJobId,
        hasImage: Boolean(job.asset),
        createdAt: job.createdAt.toISOString(),
      })),
    });
  }
  return {
    groups: result
      .sort((a, b) => (b.scheduledAt ?? "").localeCompare(a.scheduledAt ?? ""))
      .slice(0, MAX_GROUPS),
    networks,
    months,
  };
}

/** One of Cuso's month pictures as a small JPEG, for the owner's Pictures page. */
export async function readCmoPicturePreview(
  input: CusoTarget & { jobId: string },
): Promise<Buffer> {
  const cuso = await requireCuso(input);
  const job = await prisma.projectImageJob.findFirst({
    where: {
      id: input.jobId,
      projectId: cuso.projectId,
      idempotencyKey: { startsWith: KEY_PREFIX },
    },
    select: { asset: { select: { blobPathname: true } } },
  });
  if (!job?.asset) throw new CmoNotFoundError("No such picture");
  const bytes = await readAssetBytes(job.asset.blobPathname);
  const { default: sharp } = await import("sharp");
  return sharp(bytes)
    .rotate()
    .resize(PREVIEW_PX, PREVIEW_PX, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
}
