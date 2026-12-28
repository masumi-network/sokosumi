import type {
  SaveSeoAuditBriefRequest,
  SeoAuditBrief,
  SeoBriefSuggestion,
} from "@sokosumi/core-client";

export const SEO_BRIEF_OBJECTIVES = ["sales", "traffic", "support"] as const;
export const SEO_BRIEF_ROLES = [
  "guide",
  "product",
  "pricing",
  "support",
  "comparison",
  "other",
] as const;
export const SEO_BRIEF_ACTIONS = [
  "sign up",
  "buy",
  "contact sales",
  "book",
  "subscribe",
  "download",
  "call",
  "visit",
  "read",
  "none",
] as const;
export const SEO_SECONDARY_ACTIONS = [
  "newsletter",
  ...SEO_BRIEF_ACTIONS.filter((action) => action !== "none"),
] as const;

export const SEO_BRIEF_INDEX_INTENTS = ["index", "exclude", "unknown"] as const;
export const SEO_BRIEF_PAGE_LIMIT = 10;
export const SEO_BRIEF_TEXT_LIMIT = 300;
export const SEO_BRIEF_CONSTRAINTS_LIMIT = 600;
export type BriefPage = SaveSeoAuditBriefRequest["pages"][number];

/** The owner's uncommitted setup choice, bound to the private brief they read. */
export type SeoSetupGoalChoice = Pick<
  BriefPage,
  "pageId" | "action" | "secondaryAction"
> & {
  revision: number;
  changed: boolean;
};

/** Show the same single-page edit that Core will apply if this run starts. */
export function briefForReview(
  brief: SeoAuditBrief | undefined,
  goal: SeoSetupGoalChoice | null,
) {
  if (!brief || !goal?.changed || goal.revision !== brief.revision)
    return brief;
  const page = briefPage(brief.pages, goal.pageId);
  return {
    ...brief,
    pages: changeBriefPage(brief.pages, {
      ...page,
      action: goal.action,
      secondaryAction: goal.secondaryAction,
      ...(page.action !== goal.action && { completionEvent: undefined }),
    }),
  };
}

export function briefDraft({
  revision,
  audience,
  objective,
  outcome,
  constraints,
  pages,
}: SeoAuditBrief): SaveSeoAuditBriefRequest {
  return {
    expectedRevision: revision,
    audience,
    objective,
    outcome,
    constraints,
    pages,
  };
}

/** Only new drafts take defaults. A deliberately cleared field stays cleared. */
export function suggestedBrief(
  initial: SeoAuditBrief,
  suggestion: (SeoBriefSuggestion & { pageId: string }) | null,
  choice: SeoSetupGoalChoice | null = null,
) {
  const draft = briefDraft(initial);
  if (suggestion && !initial.revision) {
    draft.audience ??= suggestion.audience ?? null;
    draft.objective ??= suggestion.objective ?? null;
  }
  if (
    suggestion &&
    (suggestion.role || suggestion.action) &&
    !draft.pages.some((p) => p.pageId === suggestion.pageId) &&
    canSetBriefPage(draft.pages, suggestion.pageId)
  ) {
    draft.pages = changeBriefPage(draft.pages, {
      ...briefPage([], suggestion.pageId),
      role: suggestion.role ?? null,
      action: suggestion.action,
    });
  }
  if (choice?.changed && choice.revision === initial.revision) {
    draft.pages =
      briefForReview({ ...initial, pages: draft.pages }, choice)?.pages ??
      draft.pages;
  }
  return draft;
}

export function briefPage(pages: BriefPage[], pageId: string): BriefPage {
  return (
    pages.find((page) => page.pageId === pageId) ?? {
      pageId,
      role: null,
      job: null,
      action: null,
      indexIntent: "unknown",
    }
  );
}

export function canSetBriefPage(pages: BriefPage[], pageId: string) {
  return (
    pages.length < SEO_BRIEF_PAGE_LIMIT ||
    pages.some((page) => page.pageId === pageId)
  );
}

export function compatibleSecondary(
  action: BriefPage["action"],
  secondary: BriefPage["secondaryAction"],
) {
  return action && action !== "none" && action !== secondary
    ? secondary
    : undefined;
}

export function changeBriefPage(pages: BriefPage[], page: BriefPage) {
  if (
    page.secondaryAction &&
    !compatibleSecondary(page.action, page.secondaryAction)
  ) {
    page = { ...page, secondaryAction: undefined };
  }
  if (
    !page.role &&
    !page.job?.trim() &&
    !page.action &&
    page.indexIntent === "unknown"
  )
    return pages.filter((other) => other.pageId !== page.pageId);
  if (pages.some((other) => other.pageId === page.pageId))
    return pages.map((other) => (other.pageId === page.pageId ? page : other));
  return [...pages, page];
}

export function briefRequest(
  draft: SaveSeoAuditBriefRequest,
): SaveSeoAuditBriefRequest {
  const text = (value: string | null) => value?.trim() || null;
  return {
    ...draft,
    audience: text(draft.audience),
    outcome: text(draft.outcome),
    constraints: text(draft.constraints),
    pages: draft.pages.map((page) => ({ ...page, job: text(page.job) })),
  };
}

/** Only the goals displayed for pages in this review belong to this run. Core resolves the private revision and validates them again. */
export function selectedBriefPages(
  form: FormData,
  brief: SeoAuditBrief | undefined,
  scopeIds: string[],
) {
  const pageIds = form.getAll("sharedGoalPage");
  if (!pageIds.length) return undefined;
  if (!brief || form.get("sharedBriefRevision") !== String(brief.revision))
    throw new Error("The brief changed");
  const eligible = brief.pages
    .filter((p) => scopeIds.includes(p.pageId) && p.action)
    .map((p) => p.pageId);
  const selected = pageIds.map((id) => {
    if (typeof id !== "string" || !eligible.includes(id))
      throw new Error("Page is outside the audit");
    return id;
  });
  return { revision: brief.revision, pageIds: [...new Set(selected)] };
}
