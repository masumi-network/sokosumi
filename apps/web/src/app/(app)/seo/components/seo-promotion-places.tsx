"use client";

import type { ProjectSeoStrategy } from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import {
  SEGMENTED_CONTROL_CLASS_NAME,
  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
  SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
} from "@/components/ui/segmented-control-classes";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import { SEO_FILTER_COUNT_CLASS, SeoFilterField } from "./seo-filter-field";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import {
  type SeoPlace,
  type SeoPlaceEase,
  seoPlaces,
  seoStrategyReview,
} from "./seo-places-model";
import {
  seoCommonEase,
  seoPromotionGroups,
  seoSkippedPlace,
} from "./seo-promotion-places-model";
import {
  type SeoReviewDismissals,
  type SeoReviewTarget,
} from "./seo-review-dismissals";
import {
  SEO_ROW_ARROW_CLASS,
  SEO_ROW_LIST_CLASS,
  SeoEmpty,
  SeoFoldSummary,
  SeoMetaLine,
  SeoPageLink,
  SeoSection,
  SeoTooltip,
} from "./seo-shared";
import { StrategyActionBody } from "./seo-strategy";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type PromotionFilter = "all" | "communities" | "listings";

export interface SeoPromotionPlaceItem {
  place: SeoPlace;
  review: SeoReviewTarget | undefined;
}

/** Splits strategy promotion places into active and dismissed buckets against the viewer's review dismissals. */
export function partitionPromotionPlaces(
  strategy: ProjectSeoStrategy | null | undefined,
  dismissals: SeoReviewDismissals,
) {
  const { places } = seoPlaces(strategy?.actions ?? []);
  const active: SeoPromotionPlaceItem[] = [];
  const dismissed: { place: SeoPlace; review: SeoReviewTarget }[] = [];
  for (const place of places) {
    const review = seoStrategyReview(strategy, place.index, place.targetUrl);
    if (review && dismissals.has(review)) dismissed.push({ place, review });
    else active.push({ place, review });
  }
  return { active, dismissed };
}

function promotionPlaceTitle(
  place: SeoPlace,
  result: ReturnType<typeof useSeoResultTranslations<"App.Seo">>,
) {
  return place.task
    ? result(`strategy.links.task.${place.task}`, { site: place.name })
    : place.name;
}

/** Dedicated Promotion sub-tab listing communities, forums, directories, and product lists from the strategy. */
export function SeoPromotionPlaces({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const [filter, setFilter] = useState<PromotionFilter>("all");
  const opener = useRef<HTMLButtonElement>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const dialogTitleId = useId();
  const dialogBodyId = useId();
  async function restore(key: string, review: SeoReviewTarget) {
    setRestoringKey(key);
    try {
      await model.setReviewDismissed(review, false);
    } finally {
      setRestoringKey((current) => (current === key ? null : current));
    }
  }
  const strategy = model.data.strategy;
  const dismissals = model.reviewDismissals;
  const { active, dismissed } = partitionPromotionPlaces(strategy, dismissals);
  const communities = active.filter(({ place }) => place.targetUrl === null);
  const listings = active.filter(({ place }) => place.targetUrl !== null);
  const showFilter = communities.length > 0 && listings.length > 0;
  const activeFilter: PromotionFilter = showFilter ? filter : "all";
  const visible =
    activeFilter === "communities"
      ? communities
      : activeFilter === "listings"
        ? listings
        : active;
  const notes = strategy?.placesNotes ?? [];
  const leadAction = strategy?.actions[0];
  const leadAlreadyListed =
    leadAction &&
    [...active, ...dismissed].some(
      ({ place }) => promotionPlaceTitle(place, result) === leadAction.title,
    );
  const focusAction =
    leadAction?.title && !leadAlreadyListed ? leadAction : null;
  const commonEase = seoCommonEase(active);
  const selected = active.find(({ place }) => place.key === selectedKey);
  if (selectedKey && !selected) setSelectedKey(null);

  const filterOptions: { id: PromotionFilter; label: string; count: number }[] =
    [
      { id: "all", label: t("actions.promotion.all"), count: active.length },
      {
        id: "communities",
        label: t("actions.promotion.communities"),
        count: communities.length,
      },
      {
        id: "listings",
        label: t("actions.promotion.listings"),
        count: listings.length,
      },
    ];

  return (
    <SeoSection
      title={t("actions.promotion.title")}
      // The plan's lead step for these places says what to do with them: it is the line under the title, not a card.
      description={
        <>
          {t("actions.promotion.description")}
          {focusAction ? (
            <span
              data-testid="seo-promotion-strategy-focus"
              lang="en"
              className="mt-1 block break-words"
            >
              {focusAction.title}
            </span>
          ) : null}
        </>
      }
    >
      {showFilter ? (
        <SeoFilterField
          label={t("filterLabels.type")}
          className="items-start px-2"
        >
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              SEGMENTED_CONTROL_ON_PANEL_CLASS_NAME,
              "scroll-edge-x max-w-full min-w-0 overflow-x-auto max-sm:flex max-sm:w-full",
            )}
          >
            <legend className="sr-only">
              {t("actions.promotion.filterLabel")}
            </legend>
            {filterOptions.map(({ id, label, count }) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeFilter === id}
                data-state={activeFilter === id ? "on" : "off"}
                className={cn(
                  SEGMENTED_CONTROL_ITEM_CLASS_NAME,
                  "flex-none max-sm:h-10",
                )}
                onClick={() => setFilter(id)}
              >
                <span>{label}</span>
                <span className={SEO_FILTER_COUNT_CLASS}>{count}</span>
              </button>
            ))}
          </fieldset>
        </SeoFilterField>
      ) : null}

      {active.length === 0 && dismissed.length === 0 && notes.length === 0 ? (
        <SeoEmpty
          title={t("actions.promotion.emptyTitle")}
          body={t("actions.promotion.emptyBody")}
        />
      ) : null}

      {visible.length > 0 ? (
        <ul
          role="list"
          aria-label={t("actions.promotion.title")}
          className={SEO_ROW_LIST_CLASS}
        >
          {seoPromotionGroups(visible).map((group) => {
            const rows = group.map(({ place }) => (
              <PromotionPlaceRow
                key={place.key}
                place={place}
                commonEase={commonEase}
                onOpen={(trigger) => {
                  opener.current = trigger;
                  setSelectedKey(place.key);
                }}
              />
            ));
            const [first] = group;
            if (!first || group.length === 1) return rows;
            // One site named more than once: one row that opens to its pages. It has the shape of a place row
            // (title, then a quiet line), so it never reads as a heading over the rows after it.
            const titles = new Set(
              group.map(({ place }) => promotionPlaceTitle(place, t)),
            );
            return (
              <li key={`site:${first.place.key}`}>
                <details>
                  <SeoFoldSummary className="hover:bg-senary gap-3 rounded-none px-4 py-3 [&>svg]:text-muted-foreground">
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block text-sm font-medium break-words">
                        {titles.size === 1 ? [...titles][0] : first.place.name}
                      </span>
                      <span className="text-muted-foreground block text-xs tabular-nums">
                        {t("actions.promotion.groupPages", {
                          count: group.length,
                        })}
                      </span>
                    </span>
                  </SeoFoldSummary>
                  <ul role="list" className="border-border divide-y border-t">
                    {rows}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      ) : null}

      {dismissed.length > 0 ? (
        <details className={HOLDER_ITEM_CLASS}>
          <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
            {t("actions.dismissed.title", { count: dismissed.length })}
          </SeoFoldSummary>
          <ul
            role="list"
            aria-label={t("actions.dismissed.title", {
              count: dismissed.length,
            })}
            className="divide-border border-t divide-y"
          >
            {dismissed.map(({ place, review }) => (
              <DismissedPromotionRow
                key={place.key}
                place={place}
                review={review}
                dismissals={dismissals}
                model={model}
                restoring={restoringKey === place.key}
                onRestore={() => void restore(place.key, review)}
              />
            ))}
          </ul>
        </details>
      ) : null}

      {notes.length > 0 ? (
        <details className={HOLDER_ITEM_CLASS}>
          <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
            {t("actions.promotion.skippedTitle", { count: notes.length })}
          </SeoFoldSummary>
          <div className="space-y-2 border-t px-4 py-3 text-sm">
            <p className="text-muted-foreground">
              {t("actions.promotion.skippedHelp")}
            </p>
            <ul
              role="list"
              data-testid="seo-strategy-place-notes"
              className="divide-border divide-y"
            >
              {notes.map((note) => {
                const place = seoSkippedPlace(note);
                return (
                  <li
                    key={note}
                    className="space-y-0.5 py-2.5 first:pt-1 last:pb-0"
                  >
                    {place ? (
                      <>
                        <p lang="en" className="font-medium break-words">
                          {place.name}
                        </p>
                        <p className="text-muted-foreground text-xs break-words">
                          {t("actions.promotion.skippedBanned")}
                          {" · "}
                          <span className="tabular-nums">
                            {t("actions.promotion.seenInReads", {
                              seen: place.seen,
                              total: place.total,
                            })}
                          </span>
                          {place.terms ? (
                            <>
                              {" · "}
                              <SeoPageLink
                                quiet
                                url={place.terms}
                                label={t("actions.promotion.skippedTerms")}
                              />
                            </>
                          ) : null}
                        </p>
                      </>
                    ) : (
                      <p lang="en" className="break-words">
                        {note}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </details>
      ) : null}

      <Dialog
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelectedKey(null);
        }}
      >
        {selected ? (
          <DialogContent
            onCloseAutoFocus={(event) => {
              if (!opener.current?.isConnected) return;
              event.preventDefault();
              opener.current.focus();
            }}
            className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-y-auto overscroll-contain p-0 sm:max-w-xl"
            aria-describedby={undefined}
          >
            <div className="space-y-1 border-b px-6 pt-6 pb-4">
              <DialogTitle
                id={dialogTitleId}
                className="pe-8 text-lg leading-snug font-semibold break-words"
              >
                {promotionPlaceTitle(selected.place, t)}
              </DialogTitle>
              {selected.place.page ? (
                <p
                  lang="en"
                  className="text-muted-foreground text-xs break-words"
                >
                  {selected.place.page}
                </p>
              ) : null}
              <p className="text-muted-foreground text-xs tabular-nums">
                {[
                  t("actions.promotion.effort", { ease: selected.place.ease }),
                  selected.place.reads &&
                    t("actions.promotion.seenInReads", selected.place.reads),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {/* The audit reads the listing page, not its prices. */}
              {selected.place.targetUrl !== null ? (
                <p className="text-muted-foreground text-xs">
                  {t("actions.promotion.costUnknown")}
                </p>
              ) : null}
            </div>
            <div className="overflow-y-auto overscroll-contain px-2 py-3">
              <StrategyActionBody
                key={selected.place.key}
                action={selected.place.action}
                review={selected.review}
                model={model}
                bodyId={dialogBodyId}
                titleId={dialogTitleId}
                note={t(`strategy.links.reason.${selected.place.reason}`)}
              />
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </SeoSection>
  );
}

function PromotionPlaceRow({
  place,
  commonEase,
  onOpen,
}: {
  place: SeoPlace;
  /** The ease most places share: the row names its own ease only when it differs. */
  commonEase: SeoPlaceEase | null;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const t = useTranslations("App.Seo");
  const title = promotionPlaceTitle(place, t);
  const placeUrl = place.action.place?.url ?? place.targetUrl;

  return (
    <li
      data-promotion-place={place.targetUrl === null ? "community" : "listing"}
      className={cn(
        HOLDER_ITEM_HOVER_CLASS,
        "group/row relative flex items-center justify-between gap-3 px-4 py-3",
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={(event) => onOpen(event.currentTarget)}
            className="focus-visible:ring-ring rounded-sm text-start text-sm font-medium break-words after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
          >
            <span>{title}</span>
          </button>
          {place.action.draft ? (
            <Badge variant="outline">{t("actions.promotion.draftReady")}</Badge>
          ) : null}
        </div>
        <SeoMetaLine
          className="text-xs"
          items={[
            [
              "place",
              placeUrl ? (
                <span className="relative z-10 inline-flex max-w-full">
                  <SeoPageLink
                    quiet
                    url={placeUrl}
                    label={place.page ?? undefined}
                  />
                </span>
              ) : (
                place.page
              ),
            ],
            [
              "effort",
              place.ease !== commonEase
                ? t("actions.promotion.effort", { ease: place.ease })
                : null,
            ],
            [
              "reads",
              place.reads ? (
                <span className="tabular-nums">
                  {t("actions.promotion.seenInReads", place.reads)}
                </span>
              ) : null,
            ],
          ]}
        />
      </div>
      <ChevronRight aria-hidden className={SEO_ROW_ARROW_CLASS} />
    </li>
  );
}

function DismissedPromotionRow({
  place,
  review,
  dismissals,
  model,
  restoring,
  onRestore,
}: {
  place: SeoPlace;
  review: SeoReviewTarget;
  dismissals: SeoReviewDismissals;
  model: SeoWorkspaceModel;
  restoring: boolean;
  onRestore: () => void;
}) {
  const t = useTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const { canEdit } = model.data.availableActions;
  const title = promotionPlaceTitle(place, t);

  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 gap-3 self-center sm:flex sm:items-center">
        <span className="block min-w-0 sm:flex-1">
          <span className="text-muted-foreground block text-sm break-words">
            {title}
          </span>
          {place.page ? (
            <span
              lang="en"
              className="text-muted-foreground block text-xs break-words"
            >
              {place.page}
            </span>
          ) : null}
          <SeoDismissalReason
            reason={dismissals.reason(review)}
            canEdit={canEdit}
            pending={model.pending}
            onSave={(reason) =>
              model.setReviewDismissed(
                review,
                true,
                t("actions.dismissed.reasonSaved"),
                reason,
              )
            }
          />
        </span>
        <span
          className={cn(
            SEO_LABEL_LINE_CLASS,
            "text-muted-foreground gap-y-1 text-xs max-sm:mt-1",
          )}
        >
          <span className={SEO_LABEL_ITEM_CLASS}>
            <SeoTooltip content={tooltips("actionStatusDismissed")}>
              <span>{t("actions.dismissed.chip")}</span>
            </SeoTooltip>
          </span>
          <span className={SEO_LABEL_ITEM_CLASS}>
            <SeoLabelDot />
            {t("actions.promotion.effort", { ease: place.ease })}
          </span>
        </span>
      </span>
      {canEdit ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="text-muted-foreground shrink-0 pe-3"
          loading={restoring}
          disabled={model.pending && !restoring}
          onClick={onRestore}
        >
          {t("actions.dismissed.restore")}
        </Button>
      ) : null}
    </li>
  );
}
