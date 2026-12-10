import { flushSync } from "react-dom";

interface ScopedTransitionHost {
  startViewTransition?: (update: () => void) => { ready: Promise<void> };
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
  const start = (scope as ScopedTransitionHost | null)?.startViewTransition;
  if (!scope || typeof start !== "function") {
    update();
    return false;
  }
  start.call(scope, () => flushSync(update)).ready.catch(() => {});
  return true;
}

/**
 * Turns the main column to a new page. Without scoped transitions (Firefox
 * and its kin) the new page still rises in, matching `page-in` in CSS.
 */
export function withPageTurn(main: HTMLElement | null, update: () => void) {
  if (withScopedTransition(main, update) || !main) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  main.animate(
    { opacity: [0, 1], translate: ["0 14px", "0 0"] },
    { duration: 280, easing: "cubic-bezier(0.3, 0, 0.2, 1)" },
  );
}
