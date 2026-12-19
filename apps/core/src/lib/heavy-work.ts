import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One holder at a time; the rest wait in order or are refused. A released
 * slot passes straight to the next waiter, so it stays busy.
 */
export class Slot {
  #busy = false;
  readonly #queue: (() => void)[] = [];

  /** The slot, or null at once when it is held. */
  tryTake(): (() => void) | null {
    if (this.#busy) return null;
    this.#busy = true;
    return this.#releaser();
  }

  /** The slot once free. `signal` ending first throws `busy(reason)`. */
  async take(
    signal: AbortSignal | undefined,
    busy: (reason: unknown) => Error,
  ): Promise<() => void> {
    if (signal?.aborted) throw busy(signal.reason);
    if (!this.#busy) {
      this.#busy = true;
      return this.#releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        this.#queue.splice(this.#queue.indexOf(turn), 1);
        reject(busy(signal?.reason));
      };
      const turn = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      this.#queue.push(turn);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return this.#releaser();
  }

  #releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.#queue.shift();
      if (next) next();
      else this.#busy = false;
    };
  }
}

/**
 * The instance's memory-heavy work, one step at a time: a media settlement,
 * a video's preparation, a creative harness rendering in Core's own Chromium
 * (its sandbox down), or a Chromium session outside them. Each takes from
 * hundreds of MB to about 1.2 GB, and side by side they ran Core past its
 * 4 GB on Dec 12 and Dec 14, 2026. Serialized until a mixed run on Vercel's
 * runtime measures their peak together.
 *
 * A hold is a count: the step itself plus every browser and FFmpeg process
 * that joined it. Only Chromium (a settlement drawing its cards, a
 * preparation capturing the site) and FFmpeg join; settlement and
 * preparation never do. The slot frees when the count reaches zero, so a
 * joined browser that was aborted, or that background work keeps running,
 * never outlives it, an FFmpeg an aborted step left running holds it until
 * it exits, and the step itself never waits for a browser to close.
 */
const heavy = new Slot();

interface Hold {
  /** The step, until it releases, plus its joined browsers. */
  count: number;
  free: () => void;
}
const holding = new AsyncLocalStorage<Hold>();

function leaver(hold: Hold): () => void {
  let left = false;
  return () => {
    if (left) return;
    left = true;
    hold.count -= 1;
    if (hold.count === 0) hold.free();
  };
}

export interface HeavyHold {
  /** Runs `work` as this hold, so a browser it opens joins the hold. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** The step is done; the slot frees once its joined browsers have too. */
  release(): void;
}

/** The slot now, or null when any step holds it: the caller defers. */
export function tryTakeHeavySlot(): HeavyHold | null {
  const free = heavy.tryTake();
  if (!free) return null;
  const hold: Hold = { count: 1, free };
  return { run: (work) => holding.run(hold, work), release: leaver(hold) };
}

/**
 * For Chromium only: a place in the live hold of the step it runs in, or the
 * slot once free, waiting in order; `signal` ending first throws `busy`.
 * Resolves to the leave function. It joins synchronously, at the call, so
 * a step cannot release between the call and the join.
 */
export function takeHeavySlotForBrowser(
  signal: AbortSignal | undefined,
  busy: (reason: unknown) => Error,
): Promise<() => void> {
  const leave = joinHeavyHold();
  return leave ? Promise.resolve(leave) : heavy.take(signal, busy);
}

/**
 * A place in the live hold of the step this runs in, or undefined outside
 * one. FFmpeg joins at spawn and leaves when the process exits.
 */
export function joinHeavyHold(): (() => void) | undefined {
  const hold = holding.getStore();
  if (!hold || hold.count === 0) return undefined;
  hold.count += 1;
  return leaver(hold);
}

let shortVideoRuns = 0;

/** Short Video Harness runs going in this instance. */
export function shortVideoRunsHere(): number {
  return shortVideoRuns;
}

/** Counts a Short Video Harness run here until the returned leave is called. */
export function enterShortVideoRun(): () => void {
  shortVideoRuns += 1;
  let left = false;
  return () => {
    if (left) return;
    left = true;
    shortVideoRuns -= 1;
  };
}

const deadlines = new AsyncLocalStorage<number>();

/**
 * Runs `work` with a deadline (a cron's, or a submission lease's): every
 * browser it opens and every image decode it admits stops waiting by then,
 * and stopping for it is capacity, retried by the next run, not a failure of
 * the work. A nested deadline never extends the one around it.
 */
export function runBefore<T>(deadlineMs: number, work: () => Promise<T>) {
  const outer = deadlines.getStore();
  return deadlines.run(Math.min(deadlineMs, outer ?? deadlineMs), work);
}

/** The signal that ends at the current deadline, if there is one. */
export function deadlineSignal(): AbortSignal | undefined {
  const deadline = deadlines.getStore();
  return deadline === undefined
    ? undefined
    : AbortSignal.timeout(Math.max(0, deadline - Date.now()));
}

/**
 * An image decode outside a heavy step (an image's cutout check, references,
 * lettering mask) found no turn before its deadline. Capacity: the job goes
 * back to reservations unpaid.
 */
export class DecodeBusy extends Error {
  constructor(cause: unknown) {
    super("Image decodes on this instance stayed busy", { cause });
    this.name = "DecodeBusy";
  }
}

const decodes = new Slot();

/**
 * Runs `decode` (a few pictures within `MAX_IMAGE_PIXELS`) one at a time per
 * instance, so at most one decode runs beside one heavy step. Inside a heavy
 * step it runs at once: the step's hold already bounds it. Only the decode
 * waits, not its downloads or uploads, and only until the deadline
 * (`runBefore`), then it throws `DecodeBusy`. `signal` is the caller's own
 * budget: ending first, the wait rejects with its reason, never a decode
 * for a job that is already over.
 */
export async function decodeImage<T>(
  decode: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if ((holding.getStore()?.count ?? 0) > 0) return await decode();
  const deadline = deadlineSignal();
  const release = await decodes.take(
    signal && deadline
      ? AbortSignal.any([signal, deadline])
      : (signal ?? deadline),
    (reason) => (signal?.aborted ? signal.reason : new DecodeBusy(reason)),
  );
  try {
    // A turn handed over just as the job ended: the decode never starts.
    signal?.throwIfAborted();
    return await decode();
  } finally {
    release();
  }
}
