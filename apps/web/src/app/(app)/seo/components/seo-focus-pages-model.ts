import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_MAX_FOCUS_PAGES,
  seoAuditPlan,
  seoAuditSiteHost,
} from "@sokosumi/utils";

type SeoFocusWorkspace = Pick<ProjectSeoWorkspace, "pages" | "scope">;
type SeoFocusPage = ProjectSeoWorkspace["pages"][number];

/** The selected pages, in the order Core reads them: oldest first. */
function selectedPages(workspace: SeoFocusWorkspace): SeoFocusPage[] {
  const ids = new Set(workspace.scope.pageIds);
  return workspace.pages
    .filter((page) => ids.has(page.id))
    .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
}

export function seoPageHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const parsedUrl = (url: string) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const pageOf = ({ host, pathname, search }: URL) =>
  `${host}${pathname}${search}`;

/**
 * The name of a focus page's site: its host, with the page's path where another of `urls` has the same host, and
 * with the protocol where another of `urls` is the same page under another protocol.
 */
export function seoFocusSite(url: string, urls: readonly string[]) {
  const host = seoPageHost(url);
  if (urls.filter((item) => seoPageHost(item) === host).length < 2) return host;
  const parsed = parsedUrl(url);
  if (!parsed) return url;
  const page = pageOf(parsed);
  const protocols = new Set(
    urls.flatMap((item) => {
      const other = parsedUrl(item);
      return other && pageOf(other) === page ? [other.protocol] : [];
    }),
  );
  return protocols.size > 1 ? `${parsed.protocol}//${page}` : page;
}

/** The focus page a full audit opens on: the first selected page that stands alone, else the first selected page. */
export function seoDefaultFocusPageIds(workspace: SeoFocusWorkspace) {
  const pages = selectedPages(workspace);
  const page =
    pages.find((item) => item.relationship === "primary") ?? pages[0];
  return page ? [page.id] : [];
}

/** The focus pages still selected: a page that left the selection is no focus page. */
export function seoSelectedFocusPageIds(
  workspace: SeoFocusWorkspace,
  focus: readonly string[],
) {
  const ids = new Set(selectedPages(workspace).map((page) => page.id));
  return focus.filter((id) => ids.has(id));
}

/** Adds or removes one focus page. A page past the cap is not added, and the last focus page stays. */
export function seoToggleFocusPage(
  focus: readonly string[],
  pageId: string,
  checked: boolean,
): string[] {
  if (!checked)
    return focus.length > 1 ? focus.filter((id) => id !== pageId) : [...focus];
  if (focus.includes(pageId) || focus.length >= SEO_MAX_FOCUS_PAGES)
    return [...focus];
  return [...focus, pageId];
}

/** The full audits and the free page check these focus pages start, and the least the audits charge together. */
export function seoFocusPlan(
  workspace: SeoFocusWorkspace,
  focus: readonly string[],
) {
  const pages = selectedPages(workspace);
  const plan = seoAuditPlan(pages, focus);
  return {
    ...plan,
    pageCheckPages: pages.filter((page) =>
      plan.pageCheckPageIds.includes(page.id),
    ),
    credits: plan.audits.length * SEO_FULL_AUDIT_CREDITS,
  };
}

/**
 * Whether the request names its focus pages. A full audit of one host that starts on its first page is the single
 * audit Core runs without them, so it sends none and keeps its sitemap choice.
 */
export function seoSendsFocusPages(
  workspace: SeoFocusWorkspace,
  focus: readonly string[],
) {
  const pages = selectedPages(workspace);
  const hosts = new Set(
    pages.map((page) => seoAuditSiteHost(page.url) ?? seoPageHost(page.url)),
  );
  return hosts.size > 1 || focus.length !== 1 || focus[0] !== pages[0]?.id;
}

/** The selected pages by host, for the focus picker. */
export function seoPagesByHost(workspace: SeoFocusWorkspace) {
  const groups = new Map<string, SeoFocusPage[]>();
  for (const page of selectedPages(workspace)) {
    const host = seoAuditSiteHost(page.url) ?? seoPageHost(page.url);
    groups.set(host, [...(groups.get(host) ?? []), page]);
  }
  return [...groups].map(([host, pages]) => ({ host, pages }));
}
