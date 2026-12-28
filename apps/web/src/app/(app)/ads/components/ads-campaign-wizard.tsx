"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { GoogleSitelink } from "@sokosumi/core-client";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ImageIcon,
  type LucideIcon,
  SearchIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useCallback, useId, useRef, useState } from "react";
import {
  type FieldErrors,
  type FieldPath,
  useForm,
  useFormContext,
} from "react-hook-form";
import * as z from "zod";
import { TaskFormModalHeaderStart } from "@/app/tasks/components/task-form-modal";
import { Button } from "@/components/ui/button";
import { FileChipMiniPreview } from "@/components/ui/file-chip-mini-preview";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { ActionResultDto } from "@/lib/actions/action-result";
import { createAdCampaign, editAdCampaign } from "@/lib/actions/ads/action";
import type { ActionError } from "@/lib/actions/errors/action-error";
import {
  AD_CAMPAIGN_OBJECTIVES,
  CORE_CAMPAIGN_NOT_EDITABLE,
} from "@/lib/ads/campaign";
import {
  GOOGLE_DISPLAY_LIMITS,
  toGoogleDisplayEditSpec,
  toGoogleDisplaySpec,
} from "@/lib/ads/google-display";
import { driveImagesOnly } from "@/lib/ads/google-display-images";
import {
  EMPTY_GOOGLE_VALUES,
  type GoogleFormChange,
  type GoogleFormImage,
  type GoogleFormValues,
  googleFormChanges,
  googleFormMeaning,
  googleListChanges,
  googleSitelinkKey,
} from "@/lib/ads/google-form-values";
import { parseGoogleKeywords } from "@/lib/ads/google-keywords";
import {
  GOOGLE_SEARCH_LIMITS,
  toGoogleSearchEditSpec,
  toGoogleSearchSpec,
} from "@/lib/ads/google-search";
import type { GoogleTarget } from "@/lib/ads/targeting";
import { cn } from "@/lib/utils";

import { AdsAdPreview } from "./ads-ad-preview";
import {
  type CampaignFormProps,
  type GoogleCampaignFormProps,
  type GoogleFormOutput,
  NameAndBudgetFields,
  RefusalAlert,
  type SaveCampaignOptions,
  useBasics,
  useGoogleFormSchema,
  useSaveCampaign,
} from "./ads-campaign-form";
import { ImageUploadContext } from "./ads-display-images";
import { adsDay } from "./ads-format";
import { AdsGoogleDisplayFields } from "./ads-google-display-fields";
import {
  AdsGoogleDateFields,
  AdsKeywordsSection,
  AdsSearchAdSection,
} from "./ads-google-search-fields";
import { AdsSection } from "./ads-section";
import { AdsGoogleTargetingFields } from "./ads-targeting-fields";

const GOOGLE_TYPES = ["SEARCH", "DISPLAY"] as const;
type GoogleType = (typeof GOOGLE_TYPES)[number];

const TYPE_ICONS: Record<GoogleType, LucideIcon> = {
  SEARCH: SearchIcon,
  DISPLAY: ImageIcon,
};

const SEARCH_ONLY_FIELDS = [
  "keywords",
  "path1",
  "path2",
  "headlines",
  "descriptions",
  "sitelinks",
  "callouts",
] as const;

const DISPLAY_ONLY_FIELDS = [
  "businessName",
  "displayHeadlines",
  "longHeadline",
  "displayDescriptions",
  "images",
] as const;

type GoogleStep =
  | "type"
  | "basics"
  | "targeting"
  | "keywords"
  | "ad"
  | "review";

const GOOGLE_STEPS: Record<GoogleType, readonly GoogleStep[]> = {
  SEARCH: ["type", "basics", "targeting", "keywords", "ad", "review"],
  DISPLAY: ["type", "basics", "targeting", "ad", "review"],
};

function googleStepFields(
  step: GoogleStep,
  type: GoogleType,
): FieldPath<GoogleFormValues>[] {
  switch (step) {
    case "basics":
      return ["name", "dailyBudget", "startDate", "endDate"];
    case "targeting":
      return ["locations", "languages"];
    case "keywords":
      return ["keywords"];
    case "ad":
      return type === "SEARCH"
        ? ["finalUrl", ...SEARCH_ONLY_FIELDS.filter((f) => f !== "keywords")]
        : ["finalUrl", ...DISPLAY_ONLY_FIELDS];
    default:
      return [];
  }
}

function firstStepWithError<S extends string>(
  steps: readonly S[],
  fieldsOf: (step: S) => readonly string[],
  errors: FieldErrors,
): number {
  const index = steps.findIndex((step) =>
    fieldsOf(step).some((field) => field in errors),
  );
  return Math.max(index, 0);
}

interface WizardProps {
  accountLabel: string;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}

interface WizardFrameProps {
  accountLabel: string;
  children: ReactNode;
  labels: readonly string[];
  step: number;
  onJump: (step: number) => void;
  onSubmit: () => void;
  submitting: boolean;
  uploading?: boolean;
  wide?: boolean;
  /** What the last step's button says. */
  submitLabel: string;
  /**
   * Every step can be opened from the bar, not only earlier ones: a campaign
   * being edited is complete, so the reader goes straight to what changes.
   */
  openSteps?: boolean;
  /** The last step's button is off, as an edit with no changes saves nothing. */
  submitDisabled?: boolean;
}

function WizardFrame({
  accountLabel,
  children,
  labels,
  onJump,
  onSubmit,
  step,
  submitting,
  uploading = false,
  wide = false,
  submitLabel,
  submitDisabled = false,
  openSteps = false,
}: WizardFrameProps) {
  const t = useTranslations("App.Ads.newCampaign");
  const last = step === labels.length - 1;
  const bodyRef = useRef<HTMLDivElement>(null);
  const showStep = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    node.focus({ preventScroll: true });
  }, []);

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {step > 0 ? (
        <TaskFormModalHeaderStart key={`${step}:${submitting}`}>
          <Button
            className="text-foreground -ml-2"
            disabled={submitting}
            onClick={() => onJump(step - 1)}
            size="sm"
            type="button"
            variant="ghost"
          >
            <ArrowLeft aria-hidden className="mr-1 size-3.5" />
            {t("wizard.back")}
          </Button>
        </TaskFormModalHeaderStart>
      ) : null}

      <div className="shrink-0 px-6 py-4 md:px-8">
        <ol aria-label={t("wizard.stepsLabel")} className="flex gap-1.5">
          {labels.map((label, index) => {
            const reachable = openSteps ? index !== step : index < step;
            const content = (
              <>
                <span className="bg-border block h-[3px] overflow-hidden rounded-full">
                  <span
                    className={cn(
                      "bg-primary block size-full origin-left transition-transform duration-200 ease-out motion-reduce:transition-none",
                      index <= step ? "scale-x-100" : "scale-x-0",
                    )}
                  />
                </span>
                <span
                  className={cn(
                    "mt-2 hidden truncate text-xs sm:block",
                    index === step
                      ? "text-foreground font-medium"
                      : "text-muted-foreground",
                  )}
                >
                  {label}
                </span>
              </>
            );
            return (
              <li
                key={label}
                aria-current={index === step ? "step" : undefined}
                className="min-w-0 flex-1"
              >
                {reachable ? (
                  <button
                    className="focus-visible:ring-ring block w-full rounded-sm text-left outline-none focus-visible:ring-2 [&>span:last-child]:hover:text-foreground"
                    disabled={submitting}
                    onClick={() => onJump(index)}
                    type="button"
                  >
                    <span className="sr-only">
                      {t(openSteps ? "wizard.goTo" : "wizard.backTo", {
                        step: label,
                      })}
                    </span>
                    {content}
                  </button>
                ) : (
                  <div>
                    <span className="sr-only">{label}</span>
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <p className="text-muted-foreground mt-2 text-xs sm:hidden">
          {t("wizard.stepOf", {
            current: step + 1,
            total: labels.length,
            step: labels[step],
          })}
        </p>
      </div>

      <div
        className="app-scrollbar min-h-0 flex-1 overflow-y-auto border-t px-6 py-6 md:px-8 md:py-8"
        ref={bodyRef}
      >
        <div
          key={step}
          className={cn(
            "animate-in fade-in-0 slide-in-from-bottom-1 mx-auto flex w-full flex-col gap-8 outline-none duration-200 ease-out motion-reduce:animate-none",
            wide ? "max-w-5xl" : "max-w-2xl",
          )}
          ref={showStep}
          tabIndex={-1}
        >
          {children}
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-stretch justify-between gap-3 border-t px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center md:px-8">
        <div className="flex min-w-0 flex-col">
          <span className="text-muted-foreground truncate text-sm">
            {accountLabel}
          </span>
          {/* Always there, so the wait is announced when it starts. */}
          <span className="text-muted-foreground text-sm" role="status">
            {uploading ? t("uploadingImages") : null}
          </span>
        </div>
        <Button
          className="min-w-28 sm:ml-auto"
          disabled={uploading || (last && submitDisabled)}
          loading={last && submitting}
          type="submit"
        >
          {last ? (
            submitLabel
          ) : (
            <>
              {t("wizard.next")}
              <ArrowRight aria-hidden className="size-4" />
            </>
          )}
        </Button>
      </div>
    </form>
  );
}

function GoogleTypeStep() {
  const t = useTranslations("App.Ads.newCampaign");
  const form = useFormContext<GoogleFormValues>();
  const id = useId();
  const needs: Record<GoogleType, string[]> = {
    SEARCH: [
      t("needs.keywords"),
      t("needs.searchTexts", {
        minHeadlines: GOOGLE_SEARCH_LIMITS.headlines.min,
        maxHeadlines: GOOGLE_SEARCH_LIMITS.headlines.max,
        minDescriptions: GOOGLE_SEARCH_LIMITS.descriptions.min,
        maxDescriptions: GOOGLE_SEARCH_LIMITS.descriptions.max,
      }),
      t("needs.finalUrl"),
    ],
    DISPLAY: [
      t("needs.businessName"),
      t("needs.displayTexts", {
        maxHeadlines: GOOGLE_DISPLAY_LIMITS.headlines.max,
        maxDescriptions: GOOGLE_DISPLAY_LIMITS.descriptions.max,
      }),
      t("needs.images"),
      t("needs.finalUrl"),
    ],
  };

  return (
    <AdsSection id="campaign-wizard-type" title={t("typeTitle")}>
      <p className="text-muted-foreground -mt-3 text-sm">{t("typeIntro")}</p>
      <RadioGroup
        aria-labelledby="campaign-wizard-type"
        className="grid gap-4 sm:grid-cols-2"
        onValueChange={(value) => {
          const type = GOOGLE_TYPES.find((candidate) => candidate === value);
          if (!type) return;
          form.setValue("type", type);
          form.clearErrors(
            type === "DISPLAY" ? SEARCH_ONLY_FIELDS : DISPLAY_ONLY_FIELDS,
          );
        }}
        value={form.watch("type")}
      >
        {GOOGLE_TYPES.map((type) => {
          const Icon = TYPE_ICONS[type];
          return (
            <label
              key={type}
              className="group bg-card has-[[data-state=checked]]:border-foreground has-[:focus-visible]:ring-ring hover:bg-card-background-hover flex cursor-pointer flex-col gap-5 rounded-xl border p-5 transition-colors has-[:focus-visible]:ring-2"
              htmlFor={`${id}-${type}`}
            >
              <div className="flex items-start justify-between gap-3">
                <span
                  aria-hidden
                  className="bg-quinary text-muted-foreground group-has-[[data-state=checked]]:text-foreground flex size-10 items-center justify-center rounded-lg transition-colors"
                >
                  <Icon className="size-5" />
                </span>
                <RadioGroupItem
                  aria-describedby={`${id}-${type}-help`}
                  aria-labelledby={`${id}-${type}-name`}
                  id={`${id}-${type}`}
                  value={type}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span
                  className="text-base font-semibold"
                  id={`${id}-${type}-name`}
                >
                  {t(`types.${type}`)}
                </span>
                <span
                  className="text-muted-foreground text-sm text-pretty"
                  id={`${id}-${type}-help`}
                >
                  {t(`typeHelp.${type}`)}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-muted-foreground text-xs font-semibold">
                  {t("needs.title")}
                </span>
                <ul className="flex flex-col gap-2 text-sm">
                  {needs[type].map((need) => (
                    <li key={need} className="flex gap-2 text-pretty">
                      <Check
                        aria-hidden
                        className="text-foreground mt-0.5 size-4 shrink-0"
                      />
                      {need}
                    </li>
                  ))}
                </ul>
              </div>
            </label>
          );
        })}
      </RadioGroup>
    </AdsSection>
  );
}

function SummaryRow({
  label,
  value,
  previous,
  changed,
  items,
  onEdit,
}: {
  label: string;
  value: string;
  /** What an edit started from; struck through when it differs. */
  previous?: string;
  /** Set on an edit only: marks the row an edit changes. */
  changed?: boolean;
  /** A list edit's removed and added items, each with its own key. */
  items?: ListItemChanges;
  onEdit?: () => void;
}) {
  const t = useTranslations("App.Ads.newCampaign.review");
  const tEdit = useTranslations("App.Ads.editCampaign.changes");

  return (
    <div
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 sm:grid-cols-[10rem_minmax(0,1fr)_auto]",
        changed !== undefined && "rounded-md border px-3 py-2",
        changed === false && "border-transparent",
      )}
    >
      <dt className="text-muted-foreground text-sm">
        {label}
        {changed ? (
          <span className="text-foreground ml-2 text-xs font-medium">
            {tEdit("changed")}
          </span>
        ) : null}
      </dt>
      <dd className="col-start-1 row-start-2 min-w-0 text-sm break-words sm:col-start-2 sm:row-start-1">
        {changed && previous !== undefined && previous !== value ? (
          <>
            <del className="text-muted-foreground mr-2">
              <span className="sr-only">{tEdit("was")} </span>
              {previous}
            </del>
            <ins className="no-underline">
              <span className="sr-only">{tEdit("now")} </span>
              {value}
            </ins>
          </>
        ) : (
          value
        )}
        {items ? <ListChanges {...items} /> : null}
      </dd>
      {onEdit ? (
        <Button
          aria-label={t("editLabel", { section: label })}
          className="text-muted-foreground hover:text-foreground row-span-2 h-auto px-2 py-1 sm:row-span-1"
          onClick={onEdit}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("edit")}
        </Button>
      ) : null}
    </div>
  );
}

interface ChangedItem {
  key: string;
  node: ReactNode;
}

interface ListItemChanges {
  removed: ChangedItem[];
  added: ChangedItem[];
}

/** A list edit, item by item: what it removes, struck through, then adds. */
function ListChanges({ removed, added }: ListItemChanges) {
  const t = useTranslations("App.Ads.editCampaign.changes");
  const group = (
    kind: "removed" | "added",
    list: ChangedItem[],
    Mark: "del" | "ins",
  ) =>
    list.length > 0 ? (
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">{t(kind)}</span>
        <ul className="flex flex-wrap items-start gap-x-3 gap-y-1">
          {list.map(({ key, node }) => (
            <li className="min-w-0" key={key}>
              <Mark
                className={cn(
                  Mark === "del" ? "text-muted-foreground" : "no-underline",
                )}
              >
                {node}
              </Mark>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <div className="mt-1 flex flex-col gap-2">
      {group("removed", removed, "del")}
      {group("added", added, "ins")}
    </div>
  );
}

/** A list edit as changed items, compared by `key` and shown by `show`. */
function listItems<T>(
  before: readonly T[],
  after: readonly T[],
  key: (item: T) => string,
  show: (item: T) => ReactNode,
): ListItemChanges {
  const { removed, added } = googleListChanges(before, after, key);
  const keyed = (list: T[]) =>
    list.map((item, index) => ({
      key: `${index}:${key(item)}`,
      node: show(item),
    }));
  return { removed: keyed(removed), added: keyed(added) };
}

function textItems(
  before: readonly string[],
  after: readonly string[],
): ListItemChanges {
  return listItems(before, after, String, String);
}

/** "Sale · https://example.com/sale · Up to 50% off", for reading only. */
function sitelinkText({
  text,
  finalUrl,
  description1,
  description2,
}: GoogleSitelink): string {
  return [text, finalUrl, description1, description2]
    .filter(Boolean)
    .join(" · ");
}

/** An ad image in a review list: its thumbnail and its role. */
function ReviewImage({ image }: { image: GoogleFormImage }) {
  const t = useTranslations("App.Ads.newCampaign.ad.images");
  const role = t(`roles.${image.role}`);
  return (
    <span className="flex w-20 flex-col items-center gap-1">
      <FileChipMiniPreview
        fileName={image.name ?? t("kept", { role })}
        mediaType="image/*"
        url={image.url}
      />
      <span className="text-xs">{role}</span>
    </span>
  );
}

function targetNames(targets: readonly GoogleTarget[], all: string): string {
  return targets.length > 0 ? targets.map(({ name }) => name).join(", ") : all;
}

function useScheduleText() {
  const t = useTranslations("App.Ads.newCampaign.review");
  const formatter = useFormatter();
  const day = (value: string) => adsDay(formatter, value, { year: true });

  return (startDate: string, endDate: string) => {
    if (startDate && endDate) {
      return t("schedule.range", { start: day(startDate), end: day(endDate) });
    }
    if (startDate) return t("schedule.from", { start: day(startDate) });
    if (endDate) return t("schedule.until", { end: day(endDate) });
    return t("schedule.none");
  };
}

function useMoney(currency: string) {
  const formatter = useFormatter();
  return (value: string) =>
    formatter.number(Number(value), { style: "currency", currency });
}

/** The ad's parts an edit names on their own row, after the final URL. */
const AD_TEXT_PARTS = ["path", "businessName", "longHeadline"] as const;
const AD_LIST_PARTS = [
  "headlines",
  "descriptions",
  "sitelinks",
  "callouts",
] as const;
const AD_PART_LABELS = {
  path: "ad.displayPath",
  businessName: "ad.businessName",
  longHeadline: "ad.longHeadline",
  headlines: "ad.headlines.label",
  descriptions: "ad.descriptions.label",
  sitelinks: "ad.sitelinks.label",
  callouts: "ad.callouts.label",
} as const;

function imageItems(
  before: readonly GoogleFormImage[],
  after: readonly GoogleFormImage[],
): ListItemChanges {
  return listItems(
    before,
    after,
    ({ key }) => key,
    (image) => <ReviewImage image={image} />,
  );
}

/** The last step: the ad as it could look, then what will be saved. */
function GoogleReviewStep({
  changes,
  currency,
  goTo,
  note,
  refusal,
  typeLocked,
}: {
  /** An edit's start and what it changes; absent for a new campaign. */
  changes?: { before: GoogleFormValues; parts: readonly GoogleFormChange[] };
  currency: string;
  goTo: (step: GoogleStep) => void;
  /** Said under the summary: how the campaign is created, or what an edit does. */
  note: string;
  refusal: ReactNode;
  /** An edit keeps its type, so its row has nothing to edit. */
  typeLocked: boolean;
}) {
  const t = useTranslations("App.Ads.newCampaign");
  const tEdit = useTranslations("App.Ads.editCampaign.changes");
  const form = useFormContext<GoogleFormValues>();
  const values = form.watch();
  const money = useMoney(currency);
  const schedule = useScheduleText();
  const search = values.type === "SEARCH";
  const keywordCount = (keywords: string) =>
    t("keywords.count", {
      count: parseGoogleKeywords(keywords).keywords.length,
    });
  const before = changes?.before;
  /** On an edit, whether a part changed; undefined on a new campaign. */
  const changed = (part: GoogleFormChange) => changes?.parts.includes(part);
  const was = before && googleFormMeaning(before);
  const now = googleFormMeaning(values);

  return (
    <>
      {refusal}
      <div className="grid gap-10 lg:grid-cols-2 lg:items-start">
        <AdsSection id="campaign-wizard-preview" title={t("preview.title")}>
          <AdsAdPreview />
        </AdsSection>
        <AdsSection id="campaign-wizard-summary" title={t("review.title")}>
          <dl className="flex flex-col gap-3">
            <SummaryRow
              // An edit keeps its type: never changed, but boxed like the rest.
              changed={changes ? false : undefined}
              label={t("sections.type")}
              onEdit={typeLocked ? undefined : () => goTo("type")}
              value={t(`types.${values.type}`)}
            />
            <SummaryRow
              changed={changed("name")}
              label={t("name")}
              onEdit={() => goTo("basics")}
              previous={before?.name.trim()}
              value={values.name.trim()}
            />
            <SummaryRow
              changed={changed("dailyBudget")}
              label={t("review.dailyBudget")}
              onEdit={() => goTo("basics")}
              previous={before && money(before.dailyBudget)}
              value={money(values.dailyBudget)}
            />
            <SummaryRow
              changed={changed("schedule")}
              label={t("review.schedule.label")}
              onEdit={() => goTo("basics")}
              previous={before && schedule(before.startDate, before.endDate)}
              value={schedule(values.startDate, values.endDate)}
            />
            <SummaryRow
              changed={changed("locations")}
              label={t("targeting.locations.label")}
              onEdit={() => goTo("targeting")}
              previous={
                before &&
                targetNames(before.locations, t("targeting.locations.all"))
              }
              value={targetNames(
                values.locations,
                t("targeting.locations.all"),
              )}
            />
            <SummaryRow
              changed={changed("languages")}
              label={t("targeting.languages.label")}
              onEdit={() => goTo("targeting")}
              previous={
                before &&
                targetNames(before.languages, t("targeting.languages.all"))
              }
              value={targetNames(
                values.languages,
                t("targeting.languages.all"),
              )}
            />
            {search ? (
              <SummaryRow
                changed={changed("keywords")}
                items={
                  was && changed("keywords")
                    ? textItems(was.keywords, now.keywords)
                    : undefined
                }
                label={t("keywords.label")}
                onEdit={() => goTo("keywords")}
                previous={before && keywordCount(before.keywords)}
                value={keywordCount(values.keywords)}
              />
            ) : null}
            <SummaryRow
              changed={changed("finalUrl")}
              label={t("ad.finalUrl")}
              onEdit={() => goTo("ad")}
              previous={before?.finalUrl.trim()}
              value={values.finalUrl.trim()}
            />
            {was
              ? AD_TEXT_PARTS.filter(changed).map((part) => (
                  <SummaryRow
                    changed
                    key={part}
                    label={t(AD_PART_LABELS[part])}
                    onEdit={() => goTo("ad")}
                    previous={was[part] || tEdit("empty")}
                    value={now[part] || tEdit("empty")}
                  />
                ))
              : null}
            {was
              ? AD_LIST_PARTS.filter(changed).map((part) => (
                  <SummaryRow
                    changed
                    items={
                      part === "sitelinks"
                        ? listItems(
                            was.sitelinks,
                            now.sitelinks,
                            googleSitelinkKey,
                            sitelinkText,
                          )
                        : textItems(was[part], now[part])
                    }
                    key={part}
                    label={t(AD_PART_LABELS[part])}
                    onEdit={() => goTo("ad")}
                    value=""
                  />
                ))
              : null}
            {was && changed("images") ? (
              <SummaryRow
                changed
                items={imageItems(was.images, now.images)}
                label={t("ad.images.label")}
                onEdit={() => goTo("ad")}
                value=""
              />
            ) : null}
          </dl>
          <p className="text-muted-foreground text-sm">
            {changes?.parts.length === 0 ? tEdit("none") : note}
          </p>
        </AdsSection>
      </div>
    </>
  );
}

interface GoogleWizardSetup {
  defaultValues: GoogleFormValues;
  /** An edit keeps its type (no type step) and opens every step from the bar. */
  editing: boolean;
  startDateHint?: string;
  failedTitle: string;
  submitLabel: string;
  note: string;
  save: Pick<SaveCampaignOptions, "success" | "explain">;
  send: (
    values: GoogleFormOutput,
  ) => Promise<ActionResultDto<unknown, ActionError>>;
}

interface GoogleCampaignWizardProps
  extends GoogleCampaignFormProps,
    WizardProps {}

/**
 * A Google campaign one step at a time: what the type needs, then a review
 * with a preview of the ad and the button that saves it. The type is picked
 * first for a new campaign; an edit keeps it.
 */
function GoogleCampaignWizard({
  accountLabel,
  hasMarketProfile,
  onBusyChange,
  setup,
  targeting,
  ...props
}: GoogleCampaignWizardProps & { setup: GoogleWizardSetup }) {
  const t = useTranslations("App.Ads.newCampaign");
  const tEdit = useTranslations("App.Ads.editCampaign.changes");
  const { accountId, projectId } = props;
  const { budget, schema } = useGoogleFormSchema(props.currency);
  const form = useForm({
    resolver: zodResolver(schema),
    mode: "onTouched",
    defaultValues: setup.defaultValues,
  });
  const saving = useSaveCampaign(setup.save);
  const [uploading, setUploading] = useState(false);
  const [step, setStep] = useState(0);
  const type = form.watch("type");
  const steps = setup.editing
    ? GOOGLE_STEPS[type].filter((candidate) => candidate !== "type")
    : GOOGLE_STEPS[type];
  const current = steps[step];
  const fieldsOf = (candidate: GoogleStep) => googleStepFields(candidate, type);
  const changes = setup.editing
    ? // The form holds both types' fields; the schema's input type splits them.
      googleFormChanges(setup.defaultValues, form.watch() as GoogleFormValues)
    : null;

  async function handleNext(): Promise<void> {
    if (await form.trigger(fieldsOf(current), { shouldFocus: true })) {
      setStep(step + 1);
    }
  }

  const handleSave = form.handleSubmit(
    async (values) => {
      onBusyChange(true);
      try {
        await saving.save(() => setup.send(values));
      } finally {
        onBusyChange(false);
      }
    },
    (errors) => setStep(firstStepWithError(steps, fieldsOf, errors)),
  );

  const content: Record<GoogleStep, ReactNode> = {
    type: <GoogleTypeStep />,
    basics: (
      <AdsSection id="campaign-form-basics" title={t("sections.basics")}>
        <NameAndBudgetFields budget={budget} />
        <AdsGoogleDateFields startDateHint={setup.startDateHint} />
      </AdsSection>
    ),
    targeting: (
      <AdsSection id="campaign-form-targeting" title={t("sections.targeting")}>
        <AdsGoogleTargetingFields
          accountId={accountId}
          languageOptions={targeting.languageOptions}
          projectId={projectId}
        />
      </AdsSection>
    ),
    keywords: (
      <AdsKeywordsSection
        hasMarketProfile={hasMarketProfile}
        projectId={projectId}
      />
    ),
    ad: type === "SEARCH" ? <AdsSearchAdSection /> : <AdsGoogleDisplayFields />,
    review: (
      <GoogleReviewStep
        changes={
          changes ? { before: setup.defaultValues, parts: changes } : undefined
        }
        currency={props.currency}
        goTo={(target) => setStep(steps.indexOf(target))}
        note={setup.note}
        refusal={
          saving.refusal ? (
            <RefusalAlert
              failedTitle={setup.failedTitle}
              key={saving.refusal.attempt}
              projectId={projectId}
              refusal={saving.refusal}
            />
          ) : null
        }
        typeLocked={setup.editing}
      />
    ),
  };

  return (
    <Form {...form}>
      <ImageUploadContext value={{ uploading, setUploading }}>
        <WizardFrame
          accountLabel={accountLabel}
          labels={steps.map((candidate) => t(`steps.${candidate}`))}
          onJump={setStep}
          onSubmit={() =>
            void (current === "review" ? handleSave() : handleNext())
          }
          openSteps={setup.editing}
          step={step}
          submitDisabled={changes?.length === 0}
          submitLabel={
            changes?.length
              ? tEdit("submitCount", { count: changes.length })
              : setup.submitLabel
          }
          submitting={form.formState.isSubmitting || saving.saved}
          uploading={uploading}
          wide={current === "review"}
        >
          {content[current]}
        </WizardFrame>
      </ImageUploadContext>
    </Form>
  );
}

/**
 * Makes a Google campaign, starting from the Market profile's suggestions:
 * the type, then what that type needs, then the review that creates it
 * (paused).
 */
export function NewGoogleCampaignWizard({
  targeting,
  ...props
}: GoogleCampaignWizardProps) {
  const t = useTranslations("App.Ads.newCampaign");
  const { accountId, projectId } = props;

  return (
    <GoogleCampaignWizard
      {...props}
      setup={{
        defaultValues: {
          ...EMPTY_GOOGLE_VALUES,
          locations: targeting.defaultLocations,
          languages: targeting.defaultLanguages,
        },
        editing: false,
        failedTitle: t("errors.failed"),
        submitLabel: t("submit"),
        note: t("note.google_ads"),
        save: { success: { message: t("success"), onSaved: props.onClose } },
        send: (values) =>
          createAdCampaign({
            projectId,
            accountId,
            name: values.name.trim(),
            dailyBudget: Number(values.dailyBudget),
            google:
              values.type === "SEARCH"
                ? toGoogleSearchSpec(values)
                : toGoogleDisplaySpec({
                    ...values,
                    images: driveImagesOnly(values.images),
                  }),
          }),
      }}
      targeting={targeting}
    />
  );
}

interface EditGoogleCampaignWizardProps extends GoogleCampaignWizardProps {
  campaignId: string;
  /** Its start date can no longer change. */
  started: boolean;
  /** The campaign as it is now. */
  initialValues: GoogleFormValues;
}

/** Edits a Google campaign, starting from what it is now. */
export function EditGoogleCampaignWizard({
  campaignId,
  initialValues,
  started,
  ...props
}: EditGoogleCampaignWizardProps) {
  const t = useTranslations("App.Ads.editCampaign");
  const { accountId, projectId } = props;

  return (
    <GoogleCampaignWizard
      {...props}
      setup={{
        defaultValues: initialValues,
        editing: true,
        startDateHint: started ? t("startDateLocked") : undefined,
        failedTitle: t("errors.failed"),
        submitLabel: t("submit"),
        note: t("reviewNote"),
        save: {
          success: { message: t("success"), onSaved: props.onClose },
          // Core's 409 is also an inactive connection, which asks to reconnect.
          explain: ({ message, status }) =>
            status === 409 && message === CORE_CAMPAIGN_NOT_EDITABLE
              ? t("errors.conflict")
              : undefined,
        },
        send: (values) =>
          editAdCampaign({
            projectId,
            accountId,
            campaignId,
            name: values.name.trim(),
            dailyBudget: Number(values.dailyBudget),
            google:
              values.type === "SEARCH"
                ? toGoogleSearchEditSpec(values, { started })
                : toGoogleDisplayEditSpec(values, { started }),
          }),
      }}
    />
  );
}

type MetaStep = "basics" | "review";
const META_STEPS: readonly MetaStep[] = ["basics", "review"];
const META_STEP_FIELDS: Record<MetaStep, FieldPath<MetaValues>[]> = {
  basics: ["name", "dailyBudget", "objective"],
  review: [],
};

interface MetaValues {
  name: string;
  dailyBudget: string;
  objective: string;
}

interface NewMetaCampaignWizardProps extends CampaignFormProps, WizardProps {}

export function NewMetaCampaignWizard({
  accountLabel,
  onBusyChange,
  onClose,
  ...props
}: NewMetaCampaignWizardProps) {
  const t = useTranslations("App.Ads.newCampaign");
  const { budget, shape } = useBasics(props.currency, "meta_ads");
  const form = useForm<MetaValues>({
    resolver: zodResolver(
      z.object({
        ...shape,
        objective: z.string().min(1, t("errors.objectiveRequired")),
      }),
    ),
    mode: "onTouched",
    defaultValues: { name: "", dailyBudget: "", objective: "" },
  });
  const saving = useSaveCampaign({
    success: { message: t("success"), onSaved: onClose },
    budgetPrecisionOn422: true,
  });
  const [step, setStep] = useState(0);
  const current = META_STEPS[step];
  const money = useMoney(props.currency);
  const values = form.watch();
  const objective = AD_CAMPAIGN_OBJECTIVES.find(
    (candidate) => candidate === values.objective,
  );

  async function handleNext(): Promise<void> {
    if (await form.trigger(META_STEP_FIELDS[current], { shouldFocus: true })) {
      setStep(step + 1);
    }
  }

  const handleCreate = form.handleSubmit(
    async ({ name, dailyBudget, objective }) => {
      onBusyChange(true);
      try {
        const outcome = await saving.save(() =>
          createAdCampaign({
            projectId: props.projectId,
            accountId: props.accountId,
            name,
            dailyBudget: Number(dailyBudget),
            objective: AD_CAMPAIGN_OBJECTIVES.find(
              (candidate) => candidate === objective,
            ),
          }),
        );
        if (outcome === "budget_refused") {
          form.setError("dailyBudget", { message: budget.precisionMessage });
          setStep(0);
        }
      } finally {
        onBusyChange(false);
      }
    },
    () => setStep(0),
  );

  return (
    <Form {...form}>
      <WizardFrame
        accountLabel={accountLabel}
        labels={META_STEPS.map((candidate) => t(`steps.${candidate}`))}
        onJump={setStep}
        onSubmit={() =>
          void (current === "review" ? handleCreate() : handleNext())
        }
        step={step}
        submitLabel={t("submit")}
        submitting={form.formState.isSubmitting || saving.saved}
      >
        {current === "basics" ? (
          <AdsSection id="campaign-form-basics" title={t("sections.basics")}>
            <NameAndBudgetFields budget={budget} />
            <FormField
              control={form.control}
              name="objective"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("objective")}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder={t("objectivePlaceholder")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {AD_CAMPAIGN_OBJECTIVES.map((candidate) => (
                        <SelectItem key={candidate} value={candidate}>
                          {t(`objectives.${candidate}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </AdsSection>
        ) : (
          <>
            {saving.refusal ? (
              <RefusalAlert
                failedTitle={t("errors.failed")}
                key={saving.refusal.attempt}
                projectId={props.projectId}
                refusal={saving.refusal}
              />
            ) : null}
            <AdsSection id="campaign-wizard-summary" title={t("review.title")}>
              <dl className="flex flex-col gap-3">
                <SummaryRow
                  label={t("name")}
                  onEdit={() => setStep(0)}
                  value={values.name.trim()}
                />
                <SummaryRow
                  label={t("review.dailyBudget")}
                  onEdit={() => setStep(0)}
                  value={money(values.dailyBudget)}
                />
                <SummaryRow
                  label={t("objective")}
                  onEdit={() => setStep(0)}
                  value={objective ? t(`objectives.${objective}`) : ""}
                />
              </dl>
              <p className="text-muted-foreground text-sm">
                {t("note.meta_ads")}
              </p>
            </AdsSection>
          </>
        )}
      </WizardFrame>
    </Form>
  );
}

export function WizardSkeleton({
  accountLabel,
  steps,
}: {
  accountLabel?: string;
  steps: number;
}) {
  const t = useTranslations("App.Ads");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col"
      data-testid="ads-new-campaign-loading"
      role="status"
    >
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className="flex shrink-0 gap-1.5 px-6 py-4 md:px-8">
        {Array.from({ length: steps }, (_, index) => (
          <div key={index} className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-[3px] w-full rounded-full" />
            <Skeleton className="hidden h-3 w-16 sm:block" />
          </div>
        ))}
      </div>
      <div
        aria-hidden
        className="min-h-0 flex-1 overflow-hidden border-t px-6 py-6 md:px-8 md:py-8"
      >
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-6 w-56" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 2 }, (_, index) => (
              <div
                key={index}
                className="flex flex-col gap-5 rounded-xl border p-5"
              >
                <Skeleton className="size-10 rounded-lg" />
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-5 w-20" />
                  <Skeleton className="h-4 w-full" />
                </div>
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t px-6 py-3 md:px-8">
        <span className="text-muted-foreground truncate text-sm">
          {accountLabel ?? null}
        </span>
        <Skeleton aria-hidden className="h-10 w-28" />
      </div>
    </div>
  );
}
