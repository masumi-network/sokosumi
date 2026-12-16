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
 * a video's preparation, or a Chromium session outside them. Each takes from
 * hundreds of MB to about 1.2 GB, and side by side they ran Core past its
 * 4 GB on Dec 12 and Dec 14, 2026. Serialized until a mixed run on Vercel's
 * runtime measures their peak together.
 *
 * Reentrant: a step that holds the slot (a settlement drawing its cards in
 * Chromium) runs its nested heavy work under the same hold. The hold ends
 * with the step, so background work it started does not inherit it.
 */
const heavy = new Slot();
const holding = new AsyncLocalStorage<{ held: boolean }>();

export interface HeavyHold {
  /** Runs `work` as this hold, so its nested heavy work does not wait. */
  run<T>(work: () => Promise<T>): Promise<T>;
  release(): void;
}

function hold(release: () => void): HeavyHold {
  const token = { held: true };
  return {
    run: (work) => holding.run(token, work),
    release: () => {
      token.held = false;
      release();
    },
  };
}

const NESTED: HeavyHold = { run: (work) => work(), release: () => {} };

function holdsHeavySlot(): boolean {
  return holding.getStore()?.held === true;
}

/** The slot now, or null when another step holds it: the caller defers. */
export function tryTakeHeavySlot(): HeavyHold | null {
  if (holdsHeavySlot()) return NESTED;
  const release = heavy.tryTake();
  return release ? hold(release) : null;
}

/** The slot once free, waiting in order; `signal` ending first throws `busy`. */
export async function takeHeavySlot(
  signal: AbortSignal | undefined,
  busy: (reason: unknown) => Error,
): Promise<HeavyHold> {
  if (holdsHeavySlot()) return NESTED;
  return hold(await heavy.take(signal, busy));
}
