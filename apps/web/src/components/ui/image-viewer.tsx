"use client";

import {
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  ImageIcon,
  Minus,
  Plus,
  Printer,
  Search,
  XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type PointerEvent,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import { cn } from "@/lib/utils";

export interface ImageViewerImage {
  src: string;
  alt: string;
  downloadFilename?: string;
  downloadSrc?: string;
  /** A video plays with its own controls in place of the image. */
  isVideo?: boolean;
}

interface ImageViewerProps {
  images: readonly ImageViewerImage[];
  /** The open image; `null`, or a src missing from `images`, keeps it closed. */
  activeSrc: string | null;
  onActiveSrcChange: (src: string | null) => void;
  className?: string;
  /** Optional detail panel beside (below, on narrow screens) the open image. */
  aside?: React.ReactNode;
  /** Extra toolbar buttons for the open image, before Print. */
  actions?: React.ReactNode;
}

interface ViewerUiState {
  zoom: number;
}

/** Horizontal travel, in CSS pixels, that turns a touch into a swipe. */
const SWIPE_THRESHOLD = 50;

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
const PRINT_LOAD_TIMEOUT_MS = 10_000;
const PRINT_CLEANUP_FALLBACK_MS = 500;

// aria-disabled, not disabled: a disabled button drops focus to the body,
// and the arrow keys stop reaching the viewer after clicking to an end.
const stepButtonClassName =
  "absolute top-1/2 size-11 -translate-y-1/2 rounded-full bg-scrim-strong text-on-media hover:bg-scrim hover:text-on-media aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-scrim-strong";

export const toolbarButtonClassName =
  "size-10 md:size-9 shrink-0 rounded-full text-on-media hover:bg-on-media-quaternary hover:text-on-media";

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

function printImage(src: string, alt: string): void {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  if (!doc) {
    iframe.remove();
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleaned = false;
  let printed = false;
  let docLoaded = false;
  let imageReady = false;
  let image: HTMLImageElement | null = null;

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    iframe.onload = null;
    if (image) {
      image.onload = null;
      image.onerror = null;
    }
    iframe.remove();
  }

  function triggerPrint(): void {
    if (cleaned || printed) return;
    printed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const contentWindow = iframe.contentWindow;
    contentWindow?.addEventListener("afterprint", cleanup, { once: true });
    try {
      contentWindow?.focus();
      contentWindow?.print();
    } finally {
      if (!cleaned) {
        timer = setTimeout(cleanup, PRINT_CLEANUP_FALLBACK_MS);
      }
    }
  }

  function tryPrintWhenReady(): void {
    if (cleaned || printed || !docLoaded || !image) return;
    if (imageReady || image.complete) {
      triggerPrint();
    }
  }

  timer = setTimeout(cleanup, PRINT_LOAD_TIMEOUT_MS);

  iframe.onload = () => {
    docLoaded = true;
    tryPrintWhenReady();
  };

  doc.open();
  doc.write(`<!doctype html><html><head><title></title>
<style>
  html, body { margin: 0; padding: 0; background: #fff; }
  img { max-width: 100%; max-height: 100dvh; display: block; margin: 0 auto; }
  @media print { body { -webkit-print-color-adjust: exact; } }
</style></head><body></body></html>`);
  doc.close();

  doc.title = alt;

  image = doc.createElement("img");
  image.onload = () => {
    imageReady = true;
    tryPrintWhenReady();
  };
  image.onerror = cleanup;
  image.src = src;
  image.alt = alt;
  doc.body.appendChild(image);

  if (image.complete) {
    imageReady = true;
    if (docLoaded) {
      queueMicrotask(tryPrintWhenReady);
    }
  }
}

async function copyImageToClipboard(src: string): Promise<boolean> {
  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error("Failed to fetch image");
    const blob = await response.blob();
    const mimeType = blob.type || "image/png";
    await navigator.clipboard.write([
      new ClipboardItem({ [mimeType]: blob }),
    ]);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(src);
      return true;
    } catch {
      return false;
    }
  }
}

function ImageViewerChrome({
  src,
  alt,
  downloadFilename,
  downloadSrc,
  isVideo = false,
  position,
  total,
  onClose,
  onPrevious,
  onNext,
  aside,
  actions,
}: ImageViewerImage & {
  aside?: React.ReactNode;
  actions?: React.ReactNode;
  position: number;
  total: number;
  onClose: () => void;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const t = useTranslations("Components.ImageViewer");
  const tUi = useUiMessages();
  const [{ zoom }, setUiState] = useState<ViewerUiState>({ zoom: 1 });
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const displayName = downloadFilename ?? alt;

  function setZoom(nextZoom: number): void {
    setUiState({ zoom: clampZoom(nextZoom) });
  }

  function handleZoomIn(): void {
    setZoom(zoom + ZOOM_STEP);
  }

  function handleZoomOut(): void {
    setZoom(zoom - ZOOM_STEP);
  }

  function handleZoomReset(): void {
    setZoom(1);
  }

  function handleStageClick(): void {
    onClose();
  }

  // A zoomed image is being inspected, not browsed, so only 100% swipes:
  // neither the viewer's zoom nor a browser pinch-zoom of the page.
  function handleStagePointerDown(event: PointerEvent<HTMLDivElement>): void {
    const pageScale = window.visualViewport?.scale ?? 1;
    swipeStartRef.current =
      event.pointerType !== "mouse" && zoom === 1 && pageScale === 1
        ? { x: event.clientX, y: event.clientY }
        : null;
  }

  function handleStagePointerUp(event: PointerEvent<HTMLDivElement>): void {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) {
      return;
    }
    const deltaX = event.clientX - start.x;
    const deltaY = event.clientY - start.y;
    const isSwipe =
      Math.abs(deltaX) >= SWIPE_THRESHOLD && Math.abs(deltaX) > Math.abs(deltaY);
    if (!isSwipe) {
      return;
    }
    if (deltaX < 0) {
      onNext();
    } else {
      onPrevious();
    }
  }

  function handlePrint(): void {
    printImage(src, alt);
  }

  function handleOpenInNewTab(): void {
    window.open(src, "_blank", "noopener,noreferrer");
  }

  async function handleCopyImage(): Promise<void> {
    const copied = await copyImageToClipboard(src);
    if (copied) {
      toast.success(tUi("imageCopied"));
    } else {
      toast.error(tUi("imageCopyFailed"));
    }
  }

  return (
    <>
      <DialogTitle className="sr-only">{t("title")}</DialogTitle>
      <DialogDescription className="sr-only">{alt}</DialogDescription>
      <div
        className="flex items-center justify-between gap-3 bg-scrim-strong px-3 py-2 text-on-media"
        data-testid="image-viewer-toolbar"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="flex min-w-0 items-center gap-1">
          <DialogClose asChild>
            <Button
              type="button"
              aria-label={t("close")}
              className={toolbarButtonClassName}
              size="icon"
              variant="ghost"
            >
              <XIcon className="size-4" aria-hidden="true" />
            </Button>
          </DialogClose>
          <ImageIcon className="size-4 shrink-0 opacity-80" aria-hidden="true" />
          {total > 1 ? (
            <span className="shrink-0 text-sm text-on-media-muted tabular-nums">
              {t("position", { current: position, total })}
            </span>
          ) : null}
          <span className="truncate text-sm">{displayName}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          {isVideo ? null : (
            <Button
              type="button"
              aria-label={t("print")}
              className={toolbarButtonClassName}
              size="icon"
              variant="ghost"
              onClick={handlePrint}
            >
              <Printer className="size-4" aria-hidden="true" />
            </Button>
          )}
          <Button
            asChild
            className={toolbarButtonClassName}
            size="icon"
            variant="ghost"
          >
            <a aria-label={t("download")} download={downloadFilename} href={downloadSrc ?? src}>
              <Download className="size-4" aria-hidden="true" />
            </a>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                aria-label={t("more")}
                className={toolbarButtonClassName}
                size="icon"
                variant="ghost"
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={handleOpenInNewTab}>
                {t("openInNewTab")}
              </DropdownMenuItem>
              {isVideo ? null : (
                <DropdownMenuItem onSelect={() => void handleCopyImage()}>
                  {t("copyImage")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div
        className="relative flex min-h-0 flex-1 touch-pinch-zoom items-center justify-center bg-media-ground"
        data-testid="image-viewer-stage"
        onClick={handleStageClick}
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={() => {
          swipeStartRef.current = null;
        }}
      >
        {isVideo ? (
          <video
            aria-label={alt}
            autoPlay
            className="max-h-full max-w-full object-contain"
            controls
            onClick={(event) => {
              event.stopPropagation();
            }}
            playsInline
            src={src}
          />
        ) : (
          <img
            src={src}
            alt={alt}
            data-zoom={zoom}
            className="max-h-full max-w-full object-contain transition-transform"
            style={{ transform: `scale(${zoom})` }}
            onClick={(event) => {
              event.stopPropagation();
            }}
          />
        )}
        <div
          className={cn(
            "absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-scrim-strong px-2 py-1 text-on-media",
            // A video's own controls sit where the zoom bar would.
            isVideo && "hidden",
          )}
          data-testid="image-viewer-zoom"
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          <Button
            type="button"
            aria-label={t("zoomOut")}
            className={toolbarButtonClassName}
            size="icon"
            variant="ghost"
            disabled={zoom <= MIN_ZOOM}
            onClick={handleZoomOut}
          >
            <Minus className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            aria-label={t("zoomReset")}
            className={toolbarButtonClassName}
            size="icon"
            variant="ghost"
            onClick={handleZoomReset}
          >
            <Search className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            aria-label={t("zoomIn")}
            className={toolbarButtonClassName}
            size="icon"
            variant="ghost"
            disabled={zoom >= MAX_ZOOM}
            onClick={handleZoomIn}
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {aside ? (
        <aside className="app-scrollbar bg-background text-foreground max-h-[45dvh] shrink-0 overflow-y-auto p-4 lg:max-h-none lg:w-88">
          {aside}
        </aside>
      ) : null}
      </div>
    </>
  );
}

export function ImageViewer({
  images,
  activeSrc,
  onActiveSrcChange,
  className,
  aside,
  actions,
}: ImageViewerProps) {
  const t = useTranslations("Components.ImageViewer");
  const activeIndex = images.findIndex((image) => image.src === activeSrc);
  const activeImage = images[activeIndex];
  const previousImage =
    activeIndex > 0 ? images[activeIndex - 1] : undefined;
  const nextImage =
    activeIndex >= 0 ? images[activeIndex + 1] : undefined;

  function handleClose(): void {
    onActiveSrcChange(null);
  }

  function handlePrevious(): void {
    if (previousImage) {
      onActiveSrcChange(previousImage.src);
    }
  }

  function handleNext(): void {
    if (nextImage) {
      onActiveSrcChange(nextImage.src);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // The More menu portals out of the viewer but still bubbles here through
    // React; its own arrow keys must not step the image.
    const fromViewer =
      event.target instanceof Node && event.currentTarget.contains(event.target);
    if (
      !fromViewer ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.tagName === "VIDEO" ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      handlePrevious();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      handleNext();
    }
  }

  return (
    <Dialog
      open={activeImage !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          handleClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={cn(
          "fixed inset-0 top-0 left-0 z-50 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-media-ground p-0 shadow-none sm:max-w-none",
          className,
        )}
        data-testid="image-viewer"
        onKeyDown={handleKeyDown}
      >
        {activeImage ? (
          <ImageViewerChrome
            key={activeImage.src}
            {...activeImage}
            position={activeIndex + 1}
            total={images.length}
            onClose={handleClose}
            onPrevious={handlePrevious}
            onNext={handleNext}
            aside={aside}
            actions={actions}
          />
        ) : null}
        {[previousImage, nextImage].map((image) =>
          image && !image.isVideo ? (
            // A hidden img still fetches, so stepping shows a cached image.
            <img
              key={image.src}
              src={image.src}
              alt=""
              hidden
              data-preload
            />
          ) : null,
        )}
        {images.length > 1 ? (
          <>
            {/* Outside the per-image chrome, so the live region persists and
                a step is read out; the dialog description is not live. */}
            <p role="status" className="sr-only">
              {activeImage
                ? t("stepAnnouncement", {
                    current: activeIndex + 1,
                    total: images.length,
                    name: activeImage.downloadFilename ?? activeImage.alt,
                  })
                : null}
            </p>
            <Button
              type="button"
              aria-label={t("previous")}
              aria-disabled={previousImage === undefined || undefined}
              className={cn(stepButtonClassName, "left-4")}
              size="icon"
              variant="ghost"
              onClick={handlePrevious}
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              aria-label={t("next")}
              aria-disabled={nextImage === undefined || undefined}
              className={cn(stepButtonClassName, aside ? "right-4 lg:right-96" : "right-4")}
              size="icon"
              variant="ghost"
              onClick={handleNext}
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </Button>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
