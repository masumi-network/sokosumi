"use client";

import type {
  SetStudioAssetFeedbackData,
  StudioLogoPosition,
} from "@sokosumi/core-client";
import { Download, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ImageViewer } from "@/components/ui/image-viewer";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { cn } from "@/lib/utils";

import { imageRepeatRoute, resolveModel } from "./catalog";
import { StudioAdPreview } from "./studio-ad-preview";
import type { StudioBatchDownloadReview } from "./studio-batch";
import { StudioBatchCompareButton } from "./studio-batch-compare";
import { StudioBatchHeadlines } from "./studio-batch-headlines";
import { StudioImage } from "./studio-image";
import { StudioLogoPositionSelect } from "./studio-logo-position-select";
import { StudioAssetMenu, StudioRating } from "./studio-rating";
import {
  assetContentUrl,
  assetFileExtension,
  formatElapsed,
  isVideoAsset,
  type StudioAsset,
  type StudioCatalog,
  type StudioJob,
  type StudioLabels,
} from "./types";

/**
 * One image up close, or several beside each other.
 *
 * The same surface does both on purpose. Comparing is not a separate mode with
 * its own rules — it is the detail view with more than one thing in it, so the
 * metadata and the download are in the same place whether
 * you are looking at one image or four. Each pane is labelled with the model
 * that made it, because comparing two images without knowing which model is
 * which is not a comparison.
 */
export function StudioLightbox({
  assets,
  catalog,
  creditsByAssetId,
  elapsedByAssetId,
  labels,
  projectLogo,
  defaultLogoPosition,
  onAnimate,
  onClose,
  onCompare,
  onRate,
  onHide,
  onViewed,
  ratingBusyIds = [],
  onDownloadBatch,
  downloadingBatch,
  headlineForAsset,
  savingHeadline,
  onHeadlineChange,
  onEditWithAssistant,
  onEditWithAssistantIntent,
  editWithAssistantLabel,
  onRegenerate,
  onSchedule,
  onSelect,
  onUseAsReference,
  onWriteCaption,
  caption,
  captionSuggestion,
  onCaptionChange,
  onCaptionSuggestionResolve,
  onUndoCaption,
  siblings,
  jobs = [],
}: {
  assets: StudioAsset[];
  jobs?: readonly StudioJob[];
  catalog: StudioCatalog;
  /** What each version was debited, in credits; absent when unknown. */
  creditsByAssetId: Record<string, number>;
  /** How long the provider took per version, in milliseconds. */
  elapsedByAssetId: Record<string, number>;
  labels: StudioLabels;
  projectLogo?: string | null;
  defaultLogoPosition?: StudioLogoPosition | null;
  /** Opens the video composer on this image. Absent when no video model exists. */
  onAnimate?: (asset: StudioAsset) => void;
  onClose: () => void;
  onCompare?: (asset: StudioAsset) => void;
  onRate?: (
    asset: StudioAsset,
    input: SetStudioAssetFeedbackData["body"],
  ) => void;
  onHide?: (asset: StudioAsset) => void;
  onViewed?: (asset: StudioAsset) => void;
  ratingBusyIds?: string[];
  onDownloadBatch?: (
    asset: StudioAsset,
    logo?: StudioLogoPosition,
    review?: StudioBatchDownloadReview,
  ) => void;
  downloadingBatch?: boolean;
  headlineForAsset?: (asset: StudioAsset) => string;
  savingHeadline?: boolean;
  onHeadlineChange?: (asset: StudioAsset, headline: string) => void;
  onEditWithAssistant?: (asset: StudioAsset) => void;
  onEditWithAssistantIntent?: () => void;
  editWithAssistantLabel?: string;
  /** Absent on a CMO Project, like every other Studio write. */
  onRegenerate?: (asset: StudioAsset) => void;
  /** Opens Social with this image attached. Absent when Social is not available. */
  onSchedule?: (asset: StudioAsset) => Promise<void>;
  /** Step to another image while showing one; arrows and swipes live in the viewer. */
  onSelect: (assetId: string) => void;
  onUseAsReference?: (asset: StudioAsset) => void;
  /** Writes post text from the image prompt. Absent on a CMO Project. */
  onWriteCaption?: (asset: StudioAsset) => Promise<void>;
  /** Client-held caption for the open image. Absent until one is written. */
  caption?: string;
  /** Generated alternative, kept separate from the reader's text until accepted. */
  captionSuggestion?: string;
  onCaptionChange: (text: string) => void;
  onCaptionSuggestionResolve?: (useSuggestion: boolean) => void;
  onUndoCaption?: () => void;
  /** Every image the viewer can step through, in gallery order. */
  siblings: StudioAsset[];
}) {
  // Formatted on the client: these rows arrive from a poll, so there is no
  // server render to format them in, and a raw ISO string is not a date
  // anybody reads.
  const format = useFormatter();
  const t = useTranslations("App.Studio");
  const formatDate = (value: string) =>
    format.dateTime(new Date(value), "dateTime");
  const single = assets.length === 1 ? assets[0] : null;
  const [scheduling, setScheduling] = useState(false);
  const [writingCaption, setWritingCaption] = useState(false);
  const [logoChoice, setLogoChoice] = useState<{
    scope: string;
    position: StudioLogoPosition | undefined;
  }>();

  const viewed = useRef(new Set<string>());
  const viewResetKey = useMemo(() => [assets, onViewed], [assets, onViewed]);
  useTimeout(
    () => {
      for (const asset of assets) {
        if (viewed.current.has(asset.id)) continue;
        viewed.current.add(asset.id);
        onViewed?.(asset);
      }
    },
    assets.length > 0 ? 500 : null,
    viewResetKey,
  );

  if (assets.length === 0) return null;

  if (single) {
    const url = assetContentUrl(single);
    const logoScope = single.batchId
      ? `${single.projectId}/batch/${single.batchId}`
      : `${single.projectId}/asset/${single.id}`;
    const logoPosition = projectLogo
      ? logoChoice?.scope === logoScope
        ? logoChoice.position
        : (defaultLogoPosition ?? undefined)
      : undefined;
    const changeLogoPosition = (position: StudioLogoPosition | undefined) =>
      setLogoChoice({ scope: logoScope, position });
    return (
      <ImageViewer
        activeSrc={url}
        aside={
          <>
            {onRate || onHide ? (
              <div className="mb-4 flex items-start justify-between gap-2">
                {onRate ? (
                  <StudioRating
                    asset={single}
                    busy={ratingBusyIds.includes(single.id)}
                    details
                    onRate={onRate}
                  />
                ) : (
                  <span />
                )}
                {onHide ? (
                  <StudioAssetMenu
                    busy={ratingBusyIds.includes(single.id)}
                    onHide={() => onHide(single)}
                  />
                ) : null}
              </div>
            ) : null}
            <Metadata
              asset={single}
              catalog={catalog}
              credits={creditsByAssetId[single.id] ?? null}
              elapsed={elapsedByAssetId[single.id] ?? null}
              formatDate={formatDate}
              labels={labels}
            />
            <div aria-busy={writingCaption || undefined}>
              {caption !== undefined ? (
                <div className="mt-4">
                  <label
                    className="text-muted-foreground text-xs"
                    htmlFor="studio-asset-caption"
                  >
                    {labels.captionLabel}
                  </label>
                  <Textarea
                    aria-label={labels.captionLabel}
                    className="mt-1.5"
                    id="studio-asset-caption"
                    maxLength={500}
                    onChange={(event) => onCaptionChange(event.target.value)}
                    value={caption}
                  />
                  {onUndoCaption ? (
                    <Button onClick={onUndoCaption} size="sm" variant="ghost">
                      {labels.undoCaption}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {captionSuggestion !== undefined ? (
                <section
                  aria-label={labels.captionSuggestionLabel}
                  className="border-border mt-3 space-y-2 rounded-md border p-3"
                >
                  <p className="text-sm font-medium">
                    {labels.captionSuggestionLabel}
                  </p>
                  <p className="text-sm whitespace-pre-wrap">
                    {captionSuggestion}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onClick={() => onCaptionSuggestionResolve?.(true)}
                      size="sm"
                      variant="secondary"
                    >
                      {labels.useCaption}
                    </Button>
                    <Button
                      onClick={() => onCaptionSuggestionResolve?.(false)}
                      size="sm"
                      variant="ghost"
                    >
                      {labels.keepCaption}
                    </Button>
                  </div>
                </section>
              ) : null}
              {writingCaption ? (
                <div aria-hidden="true" className="mt-4 space-y-2">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
              ) : null}
            </div>
            <p
              aria-atomic="true"
              className={cn(
                "text-foreground text-sm",
                writingCaption && "mt-2",
              )}
              role="status"
            >
              {writingCaption ? labels.writingCaption : null}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {onCompare && single.batchId && !isVideoAsset(single) ? (
                <StudioBatchCompareButton
                  asset={single}
                  // Siblings of the preview below: each keyed by the asset,
                  // apart from each other.
                  key={`compare:${single.id}`}
                  labels={labels}
                  onCompare={onCompare}
                />
              ) : null}
              {isVideoAsset(single) ? null : (
                <StudioAdPreview
                  asset={single}
                  jobs={jobs}
                  caption={caption}
                  headline={headlineForAsset?.(single)}
                  savingHeadline={savingHeadline}
                  onHeadlineChange={
                    onHeadlineChange
                      ? (headline) => onHeadlineChange(single, headline)
                      : undefined
                  }
                  key={`preview:${single.id}`}
                  labels={labels}
                  logoPosition={logoPosition}
                  onLogoPositionChange={changeLogoPosition}
                  projectLogo={projectLogo}
                />
              )}
              {onEditWithAssistant && !isVideoAsset(single) ? (
                <Button
                  onClick={() => onEditWithAssistant(single)}
                  onFocus={onEditWithAssistantIntent}
                  onPointerDown={onEditWithAssistantIntent}
                  onPointerEnter={onEditWithAssistantIntent}
                  onTouchStart={onEditWithAssistantIntent}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {editWithAssistantLabel}
                </Button>
              ) : null}
              {onSchedule ? (
                <Button
                  loading={scheduling}
                  onClick={() => {
                    setScheduling(true);
                    void onSchedule(single).finally(() => setScheduling(false));
                  }}
                  size="sm"
                >
                  {labels.schedule}
                </Button>
              ) : null}
              {onWriteCaption ? (
                <Button
                  loading={writingCaption}
                  onClick={() => {
                    setWritingCaption(true);
                    void onWriteCaption(single).finally(() =>
                      setWritingCaption(false),
                    );
                  }}
                  size="sm"
                  variant="secondary"
                >
                  {labels.writeCaption}
                </Button>
              ) : null}
              {onRegenerate &&
              !isVideoAsset(single) &&
              imageRepeatRoute(catalog, single, 1) ? (
                <Button
                  onClick={() => onRegenerate(single)}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {labels.regenerate}
                </Button>
              ) : null}
              {onUseAsReference && !isVideoAsset(single) ? (
                <Button
                  onClick={() => onUseAsReference(single)}
                  size="sm"
                  variant="secondary"
                >
                  {labels.refine}
                </Button>
              ) : null}
              {onAnimate && !isVideoAsset(single) ? (
                <Button
                  onClick={() => onAnimate(single)}
                  size="sm"
                  variant="secondary"
                >
                  {labels.animate}
                </Button>
              ) : null}
            </div>
            {single.batchId && onDownloadBatch ? (
              <div className="border-border mt-4 space-y-2 border-t pt-4">
                {projectLogo ? (
                  <StudioLogoPositionSelect
                    label={t("logoOnBatch")}
                    onChange={changeLogoPosition}
                    value={logoPosition}
                  />
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button
                    aria-describedby="studio-batch-download-note"
                    loading={downloadingBatch}
                    disabled={savingHeadline}
                    onClick={() => onDownloadBatch(single, logoPosition)}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    <Download aria-hidden />
                    {t("downloadBatchZip")}
                  </Button>
                  {headlineForAsset && onHeadlineChange ? (
                    <StudioBatchHeadlines
                      batchId={single.batchId}
                      downloading={downloadingBatch}
                      headlineForAsset={headlineForAsset}
                      savingHeadline={savingHeadline}
                      jobs={jobs}
                      key={logoScope}
                      labels={labels}
                      onDownload={(review) =>
                        onDownloadBatch(single, logoPosition, review)
                      }
                      onHeadlineChange={onHeadlineChange}
                      projectId={single.projectId}
                    />
                  ) : null}
                </div>
                <p
                  className="text-muted-foreground text-xs"
                  id="studio-batch-download-note"
                >
                  {t("downloadBatchZipHint")}
                </p>
              </div>
            ) : null}
          </>
        }
        images={siblings.map((asset) => ({
          src: assetContentUrl(asset),
          alt: asset.prompt,
          downloadFilename: `v${asset.version}.${assetFileExtension(asset)}`,
          downloadSrc: assetContentUrl(asset, { download: true }),
          isVideo: isVideoAsset(asset),
        }))}
        onActiveSrcChange={(src) => {
          const next = siblings.find((asset) => assetContentUrl(asset) === src);
          if (next) onSelect(next.id);
          else if (src === null) onClose();
        }}
      />
    );
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent
        className="flex h-[92dvh] max-h-[92dvh] w-[96vw] max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[96vw]"
        showCloseButton={false}
      >
        <div className="border-border flex items-center justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0">
            <DialogTitle className="text-sm font-medium">
              {labels.compareSelected}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground truncate text-xs">
              {labels.compareHint}
            </DialogDescription>
          </div>
          <Button
            aria-label={labels.close}
            onClick={onClose}
            size="icon"
            variant="ghost"
          >
            <X aria-hidden />
          </Button>
        </div>

        <div
          className={cn(
            "app-scrollbar grid min-h-0 flex-1 gap-px overflow-y-auto",
            // One column per image, never a reserved empty one. Written as
            // whole class strings so the Tailwind scanner sees them.
            assets.length === 2
              ? "grid-cols-1 sm:grid-cols-2"
              : assets.length === 3
                ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
                : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4",
          )}
        >
          {assets.map((asset) => (
            <div
              className="border-border flex min-w-0 flex-col border-r last:border-r-0"
              key={asset.id}
            >
              <ImagePane asset={asset} labels={labels} />
              <div className="border-border min-w-0 border-t p-3">
                {onRate ? (
                  <div className="mb-4">
                    <StudioRating
                      asset={asset}
                      busy={ratingBusyIds.includes(asset.id)}
                      details
                      onRate={onRate}
                    />
                  </div>
                ) : null}
                <Metadata
                  asset={asset}
                  catalog={catalog}
                  compact
                  credits={creditsByAssetId[asset.id] ?? null}
                  elapsed={elapsedByAssetId[asset.id] ?? null}
                  formatDate={formatDate}
                  labels={labels}
                />
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ImagePane({
  asset,
  labels,
}: {
  asset: StudioAsset;
  labels: StudioLabels;
}) {
  return (
    <figure className="bg-muted relative flex min-h-0 flex-1 items-center justify-center p-3">
      <StudioImage asset={asset} controls fit="contain" labels={labels} />
      <figcaption className="bg-card-background text-foreground border-border absolute top-5 left-5 rounded-md border px-2 py-0.5 text-xs">
        {labels.version} {asset.version}
      </figcaption>
    </figure>
  );
}

/** Everything the studio kept about how this image was made. */
function Metadata({
  asset,
  catalog,
  compact,
  credits,
  elapsed,
  formatDate,
  labels,
}: {
  asset: StudioAsset;
  catalog: StudioCatalog;
  compact?: boolean;
  /** `null` is unknown, `0` is free: never collapse the two. */
  credits: number | null;
  elapsed: number | null;
  formatDate: (value: string) => string;
  labels: StudioLabels;
}) {
  const t = useTranslations("App.Studio");
  const model = resolveModel(catalog, asset.model);

  return (
    <dl className="space-y-1.5 text-xs">
      <Field label={labels.model}>
        <span className={cn(!model.known && "font-mono break-all")}>
          {model.label}
        </span>
        {!model.known ? (
          <span className="text-muted-foreground block">
            {labels.modelNotInCatalog}
          </span>
        ) : null}
      </Field>
      {asset.video ? (
        <Field label={labels.videoLength}>
          <span className="tabular-nums">
            {asset.video.durationSeconds}s · {asset.video.aspectRatio || "—"} ·{" "}
            {asset.video.resolution}
          </span>
        </Field>
      ) : (
        <>
          <Field label={labels.dimensions}>
            <span className="tabular-nums">
              {asset.width}×{asset.height} ·{" "}
              {asset.settings?.aspectRatio ?? "—"} ·{" "}
              {asset.settings?.resolution ?? "—"}
            </span>
          </Field>
          <Field label={labels.seed}>
            <span className="tabular-nums">
              {asset.settings?.seed ?? labels.noSeed}
            </span>
          </Field>
        </>
      )}
      {elapsed === null ? null : (
        <Field label={labels.generationTime}>
          <span className="tabular-nums">{formatElapsed(elapsed)}</span>
        </Field>
      )}
      {credits === null ? null : (
        <Field label={labels.credits}>
          <span className="tabular-nums">
            {t("creditsCount", { count: credits })}
          </span>
        </Field>
      )}
      <Field label={labels.created}>
        {/** biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing. */}
        <span>{formatDate(asset.createdAt as unknown as string)}</span>
      </Field>
      {asset.parentId ? (
        <Field label={labels.lineage}>
          <span>{labels.parentVersion}</span>
        </Field>
      ) : null}
      {compact ? null : (
        <Field label={labels.from}>
          <span className="whitespace-pre-wrap">{asset.prompt}</span>
        </Field>
      )}
    </dl>
  );
}

function Field({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
