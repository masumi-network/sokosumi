/** How long Today may take to show before the pointer gives up. */
const WAIT_MS = 3000;

/**
 * Brings Today's "Needs you" box into view and flashes it, so the owner sees
 * what Cuso's pill means. Opened from another page, Today may still be
 * loading: it looks again each frame until the box shows.
 */
export function pointAtNeeds(until = performance.now() + WAIT_MS): void {
  const box = document.querySelector<HTMLElement>(
    ".today .comment-alert, .today-needs .needs",
  );
  if (!box?.checkVisibility()) {
    if (performance.now() < until) {
      requestAnimationFrame(() => pointAtNeeds(until));
    }
    return;
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  box.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  // Its first action takes the focus, so a keyboard lands where it points.
  box.querySelector("button")?.focus({ preventScroll: true });
  // Restart the flash on a second press.
  box.removeAttribute("data-flash");
  void box.offsetWidth;
  box.setAttribute("data-flash", "");
}
