import type { Viewport } from "next";

/**
 * Shared base for root + chat Next.js `viewport` exports.
 *
 * Pinch-to-zoom remains enabled (WCAG 1.4.4). iOS Safari auto-zoom on input
 * focus is prevented by 16px mobile editable text sizes (`withEditableTextSize`).
 * Chat spreads this and adds `interactiveWidget: "resizes-content"`.
 */
export const APP_VIEWPORT_BASE = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
} as const satisfies Viewport;
