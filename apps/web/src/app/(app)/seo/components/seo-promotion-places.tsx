"use client";

import type { ProjectSeoStrategy } from "@sokosumi/core-client";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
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
} from "@/components/ui/segmented-control-classes";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDismissalReason } from "./seo-dismissal-reason";
import {
  SEO_LABEL_ITEM_CLASS,
  SEO_LABEL_LINE_CLASS,
  SeoLabelDot,
} from "./seo-label-line";
import {
  type SeoPlace,
  seoPlaces,
  seoStrategyReview,
} from "./seo-places-model";
import {
  type SeoReviewDismissals,
  type SeoReviewTarget,
  seoReviewDismissals,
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
import { StrategyActionCard } from "./seo-strategy";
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
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const strategy = model.data.strategy;
  const dismissals = model.reviewDismissals ?? seoReviewDismissals(model.data);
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
      description={t("actions.promotion.description")}
    >
      {focusAction ? (
        <div
          data-testid="seo-promotion-strategy-focus"
          className={cn(
            HOLDER_ITEM_CLASS,
            "flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-4 py-2.5 text-sm",
          )}
        >
          <span className="text-muted-foreground text-xs font-medium">
            {t("actions.promotion.strategyNextStep")}
          </span>
          <span lang="en" className="font-medium break-words">
            {focusAction.title}
          </span>
          {focusAction.expectedEffect ? (
            <span
              lang="en"
              className="text-muted-foreground text-xs break-words"
            >
              {focusAction.expectedEffect}
            </span>
          ) : null}
        </div>
      ) : null}
      {showFilter ? (
        <div className="flex px-2">
          <fieldset
            className={cn(
              SEGMENTED_CONTROL_CLASS_NAME,
              "scroll-edge-x min-w-0 overflow-x-auto",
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
                <span className="tabular-nums">{count}</span>
              </button>
            ))}
          </fieldset>
        </div>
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
          {visible.map(({ place }) => (
            <PromotionPlaceRow
              key={place.key}
              place={place}
              onOpen={() => setSelectedKey(place.key)}
            />
          ))}
        </ul>
      ) : null}

      {dismissed.length > 0 ? (
        <details className={HOLDER_ITEM_CLASS}>
          <SeoFoldSummary className="min-h-11 justify-between px-4 py-2 text-sm font-medium">
            {t("actions.dismissed.title", { count: dismissed.length })}
          </SeoFoldSummary>
          <div className="border-t p-2">
            <ul
              role="list"
              aria-label={t("actions.dismissed.title", {
                count: dismissed.length,
              })}
              className={SEO_ROW_LIST_CLASS}
            >
              {dismissed.map(({ place, review }) => (
                <DismissedPromotionRow
                  key={place.key}
                  place={place}
                  review={review}
                  dismissals={dismissals}
                  model={model}
                />
              ))}
            </ul>
          </div>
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
              data-testid="seo-strategy-place-notes"
              lang="en"
              className="list-disc space-y-1.5 ps-4 text-sm"
            >
              {notes.map((note) => (
                <li key={note} className="break-words">
                  {note}
                </li>
              ))}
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
            className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-y-auto p-4 pt-10 sm:max-w-xl"
            aria-describedby={undefined}
          >
            <DialogTitle className="sr-only">
              {promotionPlaceTitle(selected.place, result)}
            </DialogTitle>
            <StrategyActionCard
              key={selected.place.key}
              title={promotionPlaceTitle(selected.place, result)}
              action={selected.place.action}
              review={selected.review}
              model={model}
              startOpen
              page={selected.place.page}
              meta={[
                result(`strategy.links.ease.${selected.place.ease}`),
                selected.place.reads &&
                  t("actions.promotion.seenInReads", selected.place.reads),
              ]
                .filter(Boolean)
                .join(" · ")}
              note={result(`strategy.links.reason.${selected.place.reason}`)}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </SeoSection>
  );
}

function PromotionPlaceRow({
  place,
  onOpen,
}: {
  place: SeoPlace;
  onOpen: () => void;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const titleId = useId();
  const title = promotionPlaceTitle(place, result);
  const placeUrl = place.action.place?.url ?? place.targetUrl;

  return (
    <li
      data-promotion-place={place.targetUrl === null ? "community" : "listing"}
      className={cn(
        HOLDER_ITEM_HOVER_CLASS,
        "group/row relative flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:flex-nowrap",
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            id={titleId}
            onClick={onOpen}
            className="focus-visible:ring-ring rounded-sm text-start text-sm font-medium break-words after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
          >
            <span lang="en">{title}</span>
          </button>
          <Badge
            variant={place.ease === "easy" ? "secondary" : "outline"}
            lang="en"
          >
            {result(`strategy.links.ease.${place.ease}`)}
          </Badge>
          {place.action.draft ? (
            <Badge variant="secondary">
              {t("actions.promotion.draftReady")}
            </Badge>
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
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-describedby={titleId}
        className="text-muted-foreground hover:text-foreground relative z-10 shrink-0 max-sm:min-h-10"
        onClick={onOpen}
      >
        {t("actions.promotion.viewAction")}
        <ChevronRight aria-hidden className={SEO_ROW_ARROW_CLASS} />
      </Button>
    </li>
  );
}

function DismissedPromotionRow({
  place,
  review,
  dismissals,
  model,
}: {
  place: SeoPlace;
  review: SeoReviewTarget;
  dismissals: SeoReviewDismissals;
  model: SeoWorkspaceModel;
}) {
  const t = useTranslations("App.Seo");
  const result = useSeoResultTranslations("App.Seo");
  const tooltips = useTranslations("App.Seo.tooltips");
  const { canEdit } = model.data.availableActions;
  const title = promotionPlaceTitle(place, result);

  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 gap-3 self-center sm:flex sm:items-center">
        <span className="block min-w-0 sm:flex-1">
          <span
            lang="en"
            className="text-muted-foreground block text-sm break-words"
          >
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
                result("actions.dismissed.reasonSaved"),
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
          <span lang="en" className={SEO_LABEL_ITEM_CLASS}>
            <SeoLabelDot />
            {result(`strategy.links.ease.${place.ease}`)}
          </span>
        </span>
      </span>
      {canEdit ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="text-muted-foreground shrink-0 pe-3"
          loading={model.pending}
          onClick={() => void model.setReviewDismissed(review, false)}
        >
          {t("actions.dismissed.restore")}
        </Button>
      ) : null}
    </li>
  );
}
