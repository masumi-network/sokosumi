"use client";

import { getExtensionFromUrl } from "@sokosumi/utils";
import { X } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";

import { canUseNextImageSrc } from "@/config/next-image";
import { DocumentViewer } from "@/components/ui/document-viewer";
import { FileChip } from "@/components/ui/file-chip";
import { FileTypeIcon } from "@/components/ui/file-icon";
import { ImageViewer } from "@/components/ui/image-viewer";
import { VoicePlayer } from "@/components/ui/voice-player";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import { useRememberedImageSize } from "@/hooks/use-remembered-image-size";
import { cn } from "@/lib/utils";
import { classifyFilePreview } from "@/lib/utils/file-preview";
import { formatBytes } from "@/lib/utils/format-bytes";

export type FileChipMiniPreviewVariant = "thumb" | "large";

export interface FileChipMiniPreviewProps {
  url: string;
  fileName?: string | null;
  mediaType?: string | null;
  size?: number | bigint | null;
  className?: string;
  sizeClass?: string;
  variant?: FileChipMiniPreviewVariant;
  onRemove?: () => void;
  removeLabel?: string;
}

interface FileChipMiniPreviewFrameProps extends FileChipMiniPreviewProps {
  /** The caller owns the image viewer, e.g. a message's image gallery. */
  onOpenImage: () => void;
  /** Audio only: the message's transcript, shown under the player. */
  transcript?: string | null;
  onSaveTranscript?: (transcript: string) => boolean;
}

const previewTriggerClassName =
  "group bg-card-background hover:bg-card-background-hover focus-visible:ring-ring focus-visible:ring-2 relative block shrink-0 cursor-pointer overflow-hidden rounded-xl border outline-none transition-[color,background-color,border-color,transform]";

// Full width, so a ring outside the edge would be cut by the clamped message
// body's overflow-hidden. An outline inside the edge paints over the image.
const largeImageTriggerClassName =
  "min-w-0 max-h-80 w-full max-w-full shrink focus-visible:ring-0 focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

function FileChipMiniPreviewTrigger({
  url,
  fileName,
  mediaType,
  sizeClass,
  variant,
  onOpenImage,
  onOpenDocument,
}: {
  url: string;
  fileName?: string | null;
  mediaType?: string | null;
  sizeClass: string;
  variant: FileChipMiniPreviewVariant;
  onOpenImage: () => void;
  onOpenDocument: () => void;
}) {
  const t = useTranslations("Components.ImageViewer");
  const tDocument = useTranslations("Components.DocumentViewer");
  const resolvedFileName = fileName ?? url.split("/").pop() ?? url;
  const { isImage, documentKind } = classifyFilePreview(
    url,
    fileName,
    mediaType,
  );
  const extension = getExtensionFromUrl(fileName ?? url);
  const useLargeImage = variant === "large" && isImage;

  // The large preview sizes itself from the bytes; remembered, a remount in
  // a virtualized list reserves the box instead of growing a frame later.
  const largeImageSize = useRememberedImageSize(useLargeImage ? url : undefined);

  if (isImage) {
    if (useLargeImage) {
      return (
        <button
          type="button"
          aria-label={t("viewImage", { fileName: resolvedFileName })}
          className={cn(previewTriggerClassName, largeImageTriggerClassName)}
          onClick={onOpenImage}
        >
          <img
            src={url}
            alt={resolvedFileName}
            className="h-auto max-h-80 w-full max-w-full object-contain object-center"
            {...largeImageSize}
          />
        </button>
      );
    }

    const canUseNextImage = canUseNextImageSrc(url);

    return (
      <button
        type="button"
        aria-label={t("viewImage", { fileName: resolvedFileName })}
        className={cn(previewTriggerClassName, sizeClass)}
        onClick={onOpenImage}
      >
        <div className="relative size-full overflow-hidden">
          {canUseNextImage ? (
            <Image
              src={url}
              alt={resolvedFileName}
              fill
              sizes="96px"
              className="object-cover object-center"
            />
          ) : (
            // host is outside next/image remotePatterns
            <img
              src={url}
              alt={resolvedFileName}
              className="size-full object-cover object-center"
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          )}
        </div>
      </button>
    );
  }

  if (documentKind) {
    return (
      <button
        type="button"
        aria-label={tDocument("viewDocument", { fileName: resolvedFileName })}
        className={cn(previewTriggerClassName, sizeClass)}
        onClick={onOpenDocument}
      >
        <div className="text-muted-foreground flex size-full items-center justify-center">
          <div className="flex size-8 items-center justify-center rounded-md">
            <FileTypeIcon extension={extension || "file"} />
          </div>
        </div>
      </button>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={resolvedFileName}
      className={cn(previewTriggerClassName, sizeClass)}
    >
      <div className="text-muted-foreground flex size-full items-center justify-center">
        <div className="flex size-8 items-center justify-center rounded-md">
          <FileTypeIcon extension={extension || "file"} />
        </div>
      </div>
    </a>
  );
}

function FileChipMiniPreviewShell({
  url,
  fileName,
  mediaType,
  className,
  sizeClass = "size-20",
  variant = "thumb",
  onRemove,
  removeLabel,
  onOpenImage,
  wrapTrigger,
}: FileChipMiniPreviewFrameProps & {
  wrapTrigger?: (trigger: ReactNode) => ReactNode;
}) {
  const tUi = useUiMessages();
  const resolvedRemoveLabel = removeLabel ?? tUi("removeFile");
  const [isDocumentViewerOpen, setIsDocumentViewerOpen] = useState(false);
  const resolvedFileName = fileName ?? url.split("/").pop() ?? url;
  const { documentKind } = classifyFilePreview(
    url,
    fileName,
    mediaType,
  );

  const trigger = (
    <FileChipMiniPreviewTrigger
      url={url}
      fileName={fileName}
      mediaType={mediaType}
      sizeClass={sizeClass}
      variant={variant}
      onOpenImage={onOpenImage}
      onOpenDocument={() => {
        setIsDocumentViewerOpen(true);
      }}
    />
  );

  return (
    <div
      className={cn(
        "not-prose relative inline-flex",
        onRemove && "flex-col gap-1",
        className,
      )}
    >
      {wrapTrigger ? wrapTrigger(trigger) : trigger}
      {/* Remove sits under the tile, not on it: the tile is the preview's
          own target, and a corner X big enough to tap would cover a quarter
          of it. A full-width strip is 40px tall below md and 32px from md up
          (DESIGN.md → Accessibility → Touch targets). */}
      {onRemove ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={resolvedRemoveLabel}
              onClick={onRemove}
              className="press text-muted-foreground hover:bg-card-background-hover hover:text-foreground focus-visible:ring-ring inline-flex h-10 w-full items-center justify-center rounded-lg outline-none transition-[color,background-color,transform] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background md:h-8"
            >
              <X className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{resolvedRemoveLabel}</TooltipContent>
        </Tooltip>
      ) : null}
      {documentKind ? (
        <DocumentViewer
          open={isDocumentViewerOpen}
          onOpenChange={setIsDocumentViewerOpen}
          url={url}
          fileName={resolvedFileName}
          kind={documentKind}
          mediaType={mediaType}
        />
      ) : null}
    </div>
  );
}

/**
 * Sent-message / timeline surface. Video uses the full FileChip inline
 * player, audio the compact {@link VoicePlayer}; images and documents keep
 * the compact thumbnail frame.
 * Composer drafts use {@link FileChipMiniPreview} (always compact).
 */
export function FileChipMiniPreviewFrame(props: FileChipMiniPreviewFrameProps) {
  const { isVideo, isAudio } = classifyFilePreview(
    props.url,
    props.fileName,
    props.mediaType,
  );
  if (isAudio) {
    return (
      <VoicePlayer
        url={props.url}
        fileName={props.fileName ?? props.url.split("/").pop() ?? props.url}
        transcript={props.transcript}
        onSaveTranscript={props.onSaveTranscript}
        className={cn("shrink", props.className)}
      />
    );
  }
  if (isVideo) {
    return (
      <FileChip
        url={props.url}
        fileName={props.fileName}
        mediaType={props.mediaType}
        size={props.size}
        className={cn(
          // Video uses FileChip w-fit; only pass shrink so flex rows can wrap.
          // Avoid basis-full / w-full (forces full message row).
          "min-w-0 max-w-sm shrink",
          props.className,
        )}
      />
    );
  }
  return <FileChipMiniPreviewShell {...props} />;
}

export function FileChipMiniPreview(props: FileChipMiniPreviewProps) {
  const [openImageSrc, setOpenImageSrc] = useState<string | null>(null);
  const resolvedFileName =
    props.fileName ?? props.url.split("/").pop() ?? props.url;
  const prettySize = formatBytes(props.size);

  return (
    <>
      <FileChipMiniPreviewShell
        {...props}
        onOpenImage={() => {
          setOpenImageSrc(props.url);
        }}
        wrapTrigger={(trigger) => (
          <Tooltip>
            <TooltipTrigger asChild>{trigger}</TooltipTrigger>
            <TooltipContent side="top" className="max-w-64">
              <div className="flex flex-col">
                <span className="truncate">{resolvedFileName}</span>
                {prettySize ? (
                  <span className="opacity-80">{prettySize}</span>
                ) : null}
              </div>
            </TooltipContent>
          </Tooltip>
        )}
      />
      <ImageViewer
        images={[
          {
            src: props.url,
            alt: resolvedFileName,
            downloadFilename: resolvedFileName,
          },
        ]}
        activeSrc={openImageSrc}
        onActiveSrcChange={setOpenImageSrc}
      />
    </>
  );
}
