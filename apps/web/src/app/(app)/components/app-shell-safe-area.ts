/**
 * Root `viewportFit: "cover"` paints under notches / home indicator.
 * App and auth chrome must clear `env(safe-area-inset-*)`.
 * Keep full static Tailwind class strings (no runtime concatenation of
 * arbitrary values) so JIT sees them.
 */

/** Outer header pad: status/notch top + landscape left/right cutouts. */
export const APP_HEADER_SAFE_AREA_PADDING_CLASS =
  "pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" as const;

/**
 * Opaque paint for the top inset only. Used by HeaderChrome underlay so
 * the scrim does not show an empty/black notch. Height must match the
 * `pt-[env(safe-area-inset-top)]` token above.
 */
export const APP_HEADER_SAFE_AREA_UNDERLAY_CLASS =
  "pointer-events-none absolute inset-x-0 top-0 z-0 h-[env(safe-area-inset-top)] bg-background md:hidden" as const;

/**
 * Main mobile top padding: former `pt-20` (5rem) plus optional strip and top
 * safe area so content clears the fixed header's taller cover height.
 */
export const APP_MAIN_MOBILE_PT_CLASS =
  "pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]" as const;

/**
 * Scroll margin with the same clearance as `APP_MAIN_MOBILE_PT_CLASS`, so a
 * block scrolled into view lands below the fixed mobile header instead of
 * under it. From `md` the header is in flow and needs no margin.
 */
export const APP_MAIN_MOBILE_SCROLL_MT_CLASS =
  "max-md:scroll-mt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]" as const;

/**
 * Scroll padding on `<main>` matching `APP_MAIN_MOBILE_PT_CLASS`, so focused
 * controls and hash targets never hide under the fixed mobile header.
 */
export const APP_MAIN_MOBILE_SCROLL_PT_CLASS =
  "max-md:scroll-pt-[calc(5rem+var(--app-strip-height,0px)+env(safe-area-inset-top))]" as const;

/**
 * Viewport height below fixed header (`h-16` / 4rem content row + optional
 * strip + top inset). Replaces bare `100dvh-4rem` under cover.
 *
 * `dvh`, not `svh`: iOS home-screen web apps report `svh` off by the
 * status-bar height, which sized the shell past the screen and let the whole
 * room scroll. `dvh` tracks the real layout viewport there. Guarded by
 * `lib/utils/__tests__/src-walk-guards.test.ts`.
 */
export const APP_SHELL_BELOW_HEADER_MIN_HEIGHT_CLASS =
  "min-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]" as const;

/** Sticky desktop main column: same below-header calc (header is in-flow). */
export const APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS =
  "md:min-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]" as const;

export const APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS =
  "md:max-h-[calc(100dvh-4rem-var(--app-strip-height,0px)-env(safe-area-inset-top))]" as const;

/** Single strip height custom property; set only when the Preprod strip mounts. */
export const APP_PREPROD_STRIP_STYLE = {
  "--app-strip-height": "2.5rem",
} as React.CSSProperties;

/** Desktop content clearance below the fixed header (4rem row + optional strip). */
export const APP_CONTENT_MD_PT_CLASS =
  "md:pt-[calc(4rem+var(--app-strip-height,0px))]" as const;

/** Auth shell: keep ≥1.5rem (p-6) while clearing all four insets. */
export const AUTH_SHELL_SAFE_AREA_PADDING_CLASS =
  "pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.5rem,env(safe-area-inset-right))] pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1.5rem,env(safe-area-inset-left))]" as const;
