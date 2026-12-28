/** The app's pages and their addresses; Today is home, the chat one tap away. */
export const VIEW_PATHS = {
  today: "/",
  chat: "/chat",
  strategy: "/strategy",
  calendar: "/calendar",
  seo: "/seo",
  newsletter: "/newsletter",
  results: "/results",
  ads: "/ads",
  budget: "/ad-budget",
  competitors: "/competitors",
  trends: "/trends",
  brain: "/brand-brain",
  channels: "/channels",
  settings: "/settings",
  /** Keep the original address for the generated content gallery. */
  pictures: "/pictures",
} as const;

export type View = keyof typeof VIEW_PATHS;

/** "/brand-brain" → "brain"; null for an address that is not a page. */
export function viewFromPath(pathname: string): View | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  const found = Object.entries(VIEW_PATHS).find(([, href]) => href === path);
  return found ? (found[0] as View) : null;
}

/**
 * A page's address: the canonical one, or `base/<view>` when the app runs
 * under another route (the design-system fixture), so a reload stays there.
 */
export function pagePath(
  view: View,
  projectId?: string | null,
  base?: string | null,
): string {
  return base ? `${base}/${view}` : cusoPath(view, projectId);
}

/** The page an address names, under `base` when one is given. */
export function viewAtPath(
  pathname: string,
  base?: string | null,
): View | null {
  if (!base) return viewFromPath(pathname);
  const segment = pathname.slice(base.length + 1).replace(/\/+$/, "");
  return pathname.startsWith(`${base}/`) && segment in VIEW_PATHS
    ? (segment as View)
    : null;
}

/** Canonical address for a page, pinned to a Project when one is known. */
export function cusoPath(view: View, projectId?: string | null): string {
  const path = VIEW_PATHS[view];
  return projectId ? `${path}?project=${encodeURIComponent(projectId)}` : path;
}
