import { commercialJobIdOf } from "@/helpers/cmo-post-plan";
import {
  getLocalTimeParts,
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";

/**
 * How far apart one brand's posts go out (Patrick, 2026-12-22): two different
 * posts on one network at least 3 hours apart, and two different pieces on
 * any networks at least 1 hour apart. One piece cross-posted to several
 * networks at once is one piece, so it is never spaced from itself.
 */
export const CMO_SAME_NETWORK_GAP_MINUTES = 180;
export const CMO_PIECE_GAP_MINUTES = 60;

/** The hours an automatic pick stays inside, in the brand's time. */
const FIRST_MINUTE = 7 * 60;
const LAST_MINUTE = 21 * 60 + 45;
const GRID_STEP_MINUTES = 15;

/** A piece already on the calendar: the networks it goes to and when, in minutes. */
export interface CmoSpacedPiece {
  networks: readonly string[];
  at: number;
}

function gaps(
  networks: readonly string[],
  at: number,
  taken: readonly CmoSpacedPiece[],
): { sameNetwork: number; any: number } {
  let sameNetwork = Number.POSITIVE_INFINITY;
  let any = Number.POSITIVE_INFINITY;
  for (const piece of taken) {
    const gap = Math.abs(piece.at - at);
    any = Math.min(any, gap);
    if (piece.networks.some((network) => networks.includes(network)))
      sameNetwork = Math.min(sameNetwork, gap);
  }
  return { sameNetwork, any };
}

/** Whether a piece at `at` keeps the spacing rule against everything taken. */
export function cmoSpacingFits(
  networks: readonly string[],
  at: number,
  taken: readonly CmoSpacedPiece[],
): boolean {
  const { sameNetwork, any } = gaps(networks, at, taken);
  return (
    sameNetwork >= CMO_SAME_NETWORK_GAP_MINUTES && any >= CMO_PIECE_GAP_MINUTES
  );
}

/**
 * The first candidate that keeps the spacing rule; when none does, the one
 * that comes closest (widest gap on its own networks, then to any piece),
 * earlier candidates winning ties. Null only without candidates.
 */
export function cmoSpacedPick(
  networks: readonly string[],
  candidates: readonly number[],
  taken: readonly CmoSpacedPiece[],
): { at: number; fits: boolean } | null {
  let best: { at: number; score: [number, number] } | null = null;
  for (const at of candidates) {
    const { sameNetwork, any } = gaps(networks, at, taken);
    const score: [number, number] = [
      Math.min(sameNetwork, CMO_SAME_NETWORK_GAP_MINUTES),
      Math.min(any, CMO_PIECE_GAP_MINUTES),
    ];
    if (
      score[0] === CMO_SAME_NETWORK_GAP_MINUTES &&
      score[1] === CMO_PIECE_GAP_MINUTES
    )
      return { at, fits: true };
    if (
      !best ||
      score[0] > best.score[0] ||
      (score[0] === best.score[0] && score[1] > best.score[1])
    )
      best = { at, score };
  }
  return best ? { at: best.at, fits: false } : null;
}

/** Minutes of the day from `HH:MM`, or null. */
export function clockMinutes(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes < 24 * 60 && Number(match[2]) < 60 ? minutes : null;
}

export function formatClock(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/**
 * Every quarter hour of the posting day, nearest to the preferred times
 * first, so a pick that has to leave a network's good hours stays close.
 */
export function cmoDayGrid(
  preferred: readonly number[],
  /** Minutes past each quarter hour, to keep a post's organic minute. */
  offset = 0,
): number[] {
  const grid: number[] = [];
  for (let at = FIRST_MINUTE; at <= LAST_MINUTE; at += GRID_STEP_MINUTES)
    grid.push(at + offset);
  if (preferred.length === 0) return grid;
  const distance = (at: number) =>
    Math.min(...preferred.map((time) => Math.abs(time - at)));
  return grid.toSorted((a, b) => distance(a) - distance(b) || a - b);
}

const MINUTE_MS = 60_000;

/**
 * A time on one local day for a piece going to `networks`: a preferred
 * clock time first, then the nearest quarter hour, never before `notBefore`.
 * Null when nothing on that day is late enough.
 */
export function cmoSpacedTimeOnDay(input: {
  date: string;
  timeZone: string;
  networks: readonly string[];
  preferred: readonly string[];
  taken: readonly { networks: readonly string[]; at: Date }[];
  notBefore: Date;
  /** Minutes past each quarter hour the fallback grid keeps. */
  offset?: number;
}): { at: Date; fits: boolean } | null {
  const preferred = input.preferred.flatMap((time) => {
    const minutes = clockMinutes(time);
    return minutes === null ? [] : [minutes];
  });
  const candidates = [
    ...new Set([...preferred, ...cmoDayGrid(preferred, input.offset)]),
  ]
    .map((minutes) =>
      zonedDateTimeLocalToUtc(
        `${input.date}T${formatClock(minutes)}`,
        input.timeZone,
      ),
    )
    .filter(
      (at): at is Date =>
        at !== null &&
        at.getTime() >= input.notBefore.getTime() &&
        toLocalDateKey(at, input.timeZone) === input.date,
    );
  const toMinutes = (at: Date) => Math.round(at.getTime() / MINUTE_MS);
  const pick = cmoSpacedPick(
    input.networks,
    candidates.map(toMinutes),
    input.taken.map((piece) => ({
      networks: piece.networks,
      at: toMinutes(piece.at),
    })),
  );
  return pick ? { at: new Date(pick.at * MINUTE_MS), fits: pick.fits } : null;
}

/**
 * One piece of content: a video's copies on other networks (`videoOf`), a
 * commercial's posts, and an entry's linked copies (`entry@network`) share
 * it; anything else is its own piece.
 */
export function cmoPieceKey(post: { id: string; planning: unknown }): string {
  const planning =
    post.planning && typeof post.planning === "object"
      ? (post.planning as Record<string, unknown>)
      : {};
  const videoOf =
    typeof planning.videoOf === "string" ? planning.videoOf.trim() : "";
  const entry =
    typeof planning.id === "string" ? planning.id.split("@")[0]!.trim() : "";
  return videoOf || commercialJobIdOf(post.planning) || entry || post.id;
}

export interface CmoRespacePost {
  id: string;
  provider: string;
  piece: string;
  scheduledAt: Date;
  /** False for what must stay: sent, about to send, or placed by a person. */
  movable: boolean;
}

export interface CmoRespaceMove {
  id: string;
  provider: string;
  from: Date;
  to: Date;
  reason: string;
}

/** Posts move no sooner than this from now, so nothing lands in the past. */
const RESPACE_LEAD_MS = 30 * MINUTE_MS;
const DAY_MS = 86_400_000;
/** Days after its own a crowded piece may move to when its day is full. */
const RESPACE_SPILL_DAYS = 2;

function gapText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0
    ? `${hours}h ${String(rest).padStart(2, "0")}m`
    : `${rest} min`;
}

/**
 * Which posts of one brand move, and where, so its calendar keeps the
 * spacing rule. Earlier pieces keep their time; a crowded one moves to the
 * nearest time on its own day that fits (keeping its organic minute), else to
 * one of the next two days, else to its day's closest fit when that widens
 * the gap by half an hour, else stays. Cross-posted copies of one piece move
 * together, and nothing that is not movable moves.
 */
export function cmoRespacePlan(input: {
  posts: readonly CmoRespacePost[];
  timeZone: string;
  now: Date;
}): CmoRespaceMove[] {
  const groups = new Map<
    string,
    { posts: CmoRespacePost[]; at: Date; movable: boolean }
  >();
  for (const post of input.posts) {
    const key = `${post.piece}:${Math.round(post.scheduledAt.getTime() / MINUTE_MS)}`;
    const group = groups.get(key) ?? {
      posts: [],
      at: post.scheduledAt,
      movable: true,
    };
    group.posts.push(post);
    group.movable &&= post.movable;
    groups.set(key, group);
  }
  const ordered = [...groups.values()].toSorted(
    (a, b) => a.at.getTime() - b.at.getTime(),
  );
  const networksOf = (group: { posts: CmoRespacePost[] }) => [
    ...new Set(group.posts.map((post) => post.provider)),
  ];
  const taken: { networks: string[]; at: Date }[] = ordered
    .filter((group) => !group.movable)
    .map((group) => ({ networks: networksOf(group), at: group.at }));
  const notBefore = new Date(input.now.getTime() + RESPACE_LEAD_MS);
  const toMinutes = (at: Date) => Math.round(at.getTime() / MINUTE_MS);
  const minutesOf = (pieces: readonly { networks: string[]; at: Date }[]) =>
    pieces.map((piece) => ({
      networks: piece.networks,
      at: toMinutes(piece.at),
    }));
  const asPieces = () => minutesOf(taken);
  const moves: CmoRespaceMove[] = [];
  for (const [index, group] of ordered.entries()) {
    if (!group.movable) continue;
    const networks = networksOf(group);
    const at = toMinutes(group.at);
    if (cmoSpacingFits(networks, at, asPieces())) {
      taken.push({ networks, at: group.at });
      continue;
    }
    const day = toLocalDateKey(group.at, input.timeZone);
    const local = getLocalTimeParts(group.at, input.timeZone);
    // A later post still holds its time: never move onto it.
    const around = [
      ...taken,
      ...ordered
        .slice(index + 1)
        .filter((later) => later.movable)
        .map((later) => ({ networks: networksOf(later), at: later.at })),
    ];
    const pickOn = (spill: number) =>
      cmoSpacedTimeOnDay({
        date: new Date(Date.parse(`${day}T00:00:00Z`) + spill * DAY_MS)
          .toISOString()
          .slice(0, 10),
        timeZone: input.timeZone,
        networks,
        preferred: [formatClock(local.hour * 60 + local.minute)],
        taken: around,
        notBefore,
        offset: local.minute % GRID_STEP_MINUTES,
      });
    let target: Date | null = null;
    for (let spill = 0; spill <= RESPACE_SPILL_DAYS && !target; spill++) {
      const pick = pickOn(spill);
      if (pick?.fits) target = pick.at;
    }
    const crowded = gaps(networks, at, asPieces());
    if (!target) {
      // A full day: the closest fit on it, when that widens the gap by half an hour.
      const closest = pickOn(0);
      const before = gaps(networks, at, minutesOf(around));
      const after =
        closest && gaps(networks, toMinutes(closest.at), minutesOf(around));
      if (
        closest &&
        after &&
        after.any >= CMO_PIECE_GAP_MINUTES &&
        after.sameNetwork >= before.sameNetwork + 30
      )
        target = closest.at;
    }
    if (!target) {
      taken.push({ networks, at: group.at });
      continue;
    }
    const reason =
      crowded.sameNetwork < CMO_SAME_NETWORK_GAP_MINUTES
        ? `${gapText(crowded.sameNetwork)} from another post on ${networks.join("+")} (rule: 3h)`
        : `${gapText(crowded.any)} from another piece (rule: 1h)`;
    taken.push({ networks, at: target });
    for (const post of group.posts)
      moves.push({
        id: post.id,
        provider: post.provider,
        from: post.scheduledAt,
        to: target,
        reason,
      });
  }
  return moves;
}
