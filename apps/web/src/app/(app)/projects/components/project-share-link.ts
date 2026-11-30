import type { ProjectShare } from "@sokosumi/core-client";

/** The client link; null: none yet; undefined: still reading it. */
export type ShareLink = string | null | undefined;

/**
 * The client link for a share Core returned. Called from event and action
 * callbacks only, never while rendering, so `window` is always there.
 */
export function toShareLink(share: ProjectShare | null): string | null {
  return share
    ? new URL(`/share/${share.token}`, window.location.origin).toString()
    : null;
}
