"use client";

import { type RefObject, useEffect } from "react";

import { useMediaQuery } from "./use-media-query";

/** Depth: how far the page's scroll moves the layers, in px at most. */
const DEPTH_MAX = 300;

/**
 * Depth's parallax (`?cuso-env=depth`): the pages' `.scroll` column sets
 * `--cuso-scroll` (0 to 300) on the stage; each layer shifts by its own
 * share of it. Not at all under reduced motion.
 */
export function useCusoParallax(
  stage: RefObject<HTMLElement | null>,
  on: boolean,
): void {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)", true);
  useEffect(() => {
    const node = stage.current;
    if (!on || still || !node) return;
    let frame = 0;
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches(".scroll"))
        return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        node.style.setProperty(
          "--cuso-scroll",
          String(Math.min(target.scrollTop, DEPTH_MAX)),
        ),
      );
    };
    // `scroll` does not bubble; capture catches whichever column is mounted.
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      cancelAnimationFrame(frame);
      node.style.removeProperty("--cuso-scroll");
    };
  }, [stage, on, still]);
}
