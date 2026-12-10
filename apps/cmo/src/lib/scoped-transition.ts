import { flushSync } from "react-dom";

interface ScopedViewTransition {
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
  scope: HTMLElement | null,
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

// The page turn still playing in each main column.
const turning = new WeakMap<HTMLElement, ScopedViewTransition>();
// The fallback rise still playing in each main column.
const rising = new WeakMap<HTMLElement, Animation>();

/**
 * Turns the main column to a new page. A turn pressed while another still
 * plays drops the half-faded page at once instead of snapping it back to
 * full before it fades, so quick presses never flicker. Without scoped
 * transitions (Firefox and its kin) the new page still rises in, matching
 * `page-in` in CSS.
 */
export function withPageTurn(main: HTMLElement | null, update: () => void) {
  if (!main) return update();
  if (turning.has(main)) main.setAttribute("data-turn-again", "");
  const transition = startScoped(main, update);
  if (transition) {
    turning.set(main, transition);
    void transition.finished
      .catch(() => {})
      .then(() => {
        if (turning.get(main) !== transition) return;
        turning.delete(main);
        main.removeAttribute("data-turn-again");
      });
    return;
  }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  rising.get(main)?.cancel();
  const rise = main.animate(
    { opacity: [0, 1], translate: ["0 6px", "0 0"] },
    { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  );
  // A later turn cancels this rise, which rejects `finished`.
  rise.finished.catch(() => {});
  rising.set(main, rise);
}
