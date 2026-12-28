import { flushSync } from "react-dom";

interface ScopedViewTransition {
  types?: { add: (type: string) => void };
  ready: Promise<void>;
  finished: Promise<void>;
}

interface ScopedTransitionHost {
  startViewTransition?: (update: () => void) => ScopedViewTransition;
}

/**
 * Runs `update` in a view transition scoped to `scope`, so the change
 * animates while the rest of the page stays live. A browser without scoped
 * transitions applies it at once. Returns the transition, or null when none ran.
 */
function startScoped(
  scope: object | null,
  update: () => void,
): ScopedViewTransition | null {
  const start = (scope as ScopedTransitionHost | null)?.startViewTransition;
  if (!scope || typeof start !== "function") {
    update();
    return null;
  }
  const transition = start.call(scope, () => flushSync(update));
  transition.ready.catch(() => {});
  transition.finished.catch(() => {});
  return transition;
}

/**
 * Runs `update` in a view transition scoped to `scope`, so the change
 * animates while the rest of the page stays live. A browser without scoped
 * transitions applies it at once. Returns whether a transition ran.
 */
export function withScopedTransition(
  scope: HTMLElement | null,
  update: () => void,
): boolean {
  return startScoped(scope, update) !== null;
}

/**
 * Runs `update` in a view transition over the whole document: each named part
 * moves from its old box to its new one as a picture, so nothing is laid out
 * again while it plays. Applied at once without the API or with reduced
 * motion. Returns whether a transition ran.
 */
export function withViewTransition(update: () => void, type?: string): boolean {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return false;
  }
  const transition = startScoped(document, update);
  if (type) transition?.types?.add(type);
  return transition !== null;
}

// The page turn still playing in each main column.
const turning = new WeakMap<HTMLElement, Animation[]>();

type TurnTrack = [PropertyIndexedKeyframes, KeyframeAnimationOptions];

// The last block on screen starts this long after the first.
const STAGGER_MS = 200;
// One in this many turns plays the interlace instead of the step fade.
const INTERLACE_ODDS = 20;

// A fade in four hard steps, like an old screen warming up.
const STEP_FADE: TurnTrack[] = [
  [{ opacity: [0, 1] }, { duration: 240, easing: "steps(4, jump-start)" }],
];

// A scanline mask that shows the top `lit` px of every 4px line pair: a 4px
// tile with one opaque bar, repeated down the block.
const scanlines = (lit: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='4' height='4' shape-rendering='crispEdges'><rect width='4' height='${lit}'/></svg>`,
  )}")`;

// Every fourth line first, then the lines between fill in. The steps land
// each mask exactly on its keyframe, so all three show for 100ms each; a
// plain discrete mask would flip at the midpoints and drag at the end.
const INTERLACE: TurnTrack[] = [
  [
    { maskImage: [scanlines(1), scanlines(2), scanlines(3), "none"] },
    { duration: 400, easing: "steps(4, jump-none)" },
  ],
  [{ opacity: [0.4, 1] }, { duration: 300, easing: "ease-out" }],
];

// The blocks a page stacks top to bottom: the children of its first element
// that holds more than one.
function pageBlocks(root: Element): Element[] {
  let page = root;
  while (page.children.length === 1) page = page.children[0];
  return page.children.length > 0 ? [...page.children] : [page];
}

/**
 * Turns the main column to a new page: the old page goes at once and the new
 * one steps in block by block, top to bottom; now and then it comes in as
 * interlaced lines instead. No snapshot of the old page is taken, so no stale
 * or mis-scaled frame of it can flash, and every browser gets the same turn.
 * The phone's top bar holds still. A turn pressed while one still plays
 * starts again on the newer page.
 */
export function withPageTurn(main: HTMLElement | null, update: () => void) {
  if (!main) return update();
  for (const animation of turning.get(main) ?? []) animation.cancel();
  turning.delete(main);
  // What stays across the turn (the top bar, a banner) holds still; only the
  // new page steps in.
  const kept = new Set(main.children);
  flushSync(update);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const tracks = Math.random() * INTERLACE_ODDS < 1 ? INTERLACE : STEP_FADE;
  const top = main.getBoundingClientRect().top;
  const height = main.clientHeight || innerHeight;
  const animations = [...main.children]
    .filter((child) => !kept.has(child))
    .flatMap(pageBlocks)
    .flatMap((block) => {
      // A block holds the turn's first frame until the turn reaches its
      // place on screen.
      const below = block.getBoundingClientRect().top - top;
      const delay =
        (Math.min(Math.max(below, 0), height) / height) * STAGGER_MS;
      return tracks.map(([keyframes, options]) =>
        block.animate(keyframes, { ...options, delay, fill: "backwards" }),
      );
    });
  turning.set(main, animations);
  // A later turn cancels these, which rejects `finished`. Once they settle,
  // let go of them so the old page's blocks are not held.
  void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
    if (turning.get(main) === animations) turning.delete(main);
  });
}

/** A short release even for keyboard activation and clicks between frames. */
export function bounceControl(target: EventTarget) {
  if (!(target instanceof Element)) return;
  const control = target.closest<HTMLElement>(
    "button:not(:disabled), a.button, .nav a, a.tab, .ob-who-item, .settings-split nav a",
  );
  if (
    !control?.animate ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  control.animate(
    [{ scale: "0.97" }, { scale: "1.012", offset: 0.56 }, { scale: "1" }],
    { duration: 185, easing: "ease-out" },
  );
}
