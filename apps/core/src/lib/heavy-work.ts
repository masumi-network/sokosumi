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
 * Only Chromium joins a step that holds the slot (a settlement drawing its
 * cards, a preparation capturing the site): settlement and preparation never
 * do. The step's hold ends when the step returns and every browser that
 * joined it has closed, so a joined browser that was aborted, or that work
 * started in the background keeps running, never outlives the slot.
 */
const heavy = new Slot();

interface Token {
  held: boolean;
  /** Browsers that joined this hold; its release waits for them to close. */
  joined: Set<Promise<void>>;
}
const holding = new AsyncLocalStorage<Token>();

export interface HeavyHold {
  /** Runs `work` as this hold, so a browser it opens joins the hold. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Frees the slot once every browser that joined the hold has closed. */
  release(): Promise<void>;
  /** For a joined browser: `closed` settles once its Chromium is gone. */
  track(closed: Promise<void>): void;
}

function hold(release: () => void): HeavyHold {
  const token: Token = { held: true, joined: new Set() };
  let releasing: Promise<void> | undefined;
  return {
    run: (work) => holding.run(token, work),
    release: () => {
      releasing ??= (async () => {
        token.held = false;
        await Promise.allSettled([...token.joined]);
        release();
      })();
      return releasing;
    },
    track: () => {},
  };
}

/** The slot now, or null when any step holds it: the caller defers. */
export function tryTakeHeavySlot(): HeavyHold | null {
  const release = heavy.tryTake();
  return release ? hold(release) : null;
}

/**
 * For Chromium only: the hold of the step it runs in, or the slot once free,
 * waiting in order; `signal` ending first throws `busy`.
 */
export async function takeHeavySlotForBrowser(
  signal: AbortSignal | undefined,
  busy: (reason: unknown) => Error,
): Promise<HeavyHold> {
  const token = holding.getStore();
  if (token?.held) {
    return {
      run: (work) => work(),
      release: async () => {},
      track: (closed) => {
        token.joined.add(closed);
      },
    };
  }
  return hold(await heavy.take(signal, busy));
}

const deadlines = new AsyncLocalStorage<number>();

/**
 * Runs `work` with an invocation deadline (a cron's): every browser it opens
 * stops by then, and stopping for it is capacity (`BrowserBusy`), retried by
 * the next run, not a failure of the work.
 */
export function runBefore<T>(deadlineMs: number, work: () => Promise<T>) {
  return deadlines.run(deadlineMs, work);
}

export function invocationDeadline(): number | undefined {
  return deadlines.getStore();
}
