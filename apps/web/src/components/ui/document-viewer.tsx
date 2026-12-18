"use client";

import { lazyChunk, usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { getExtensionFromUrl } from "@sokosumi/utils";
import { Download, ExternalLink, FileText, XIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChunkBoundary } from "@/components/lazy-chunk";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import { cn } from "@/lib/utils";
import {
  type DocumentPreviewKind,
  officeExtensionFromMediaType,
  officeViewerUrl,
  pdfEmbedUrl,
  stripForcedDownloadParam,
} from "@/lib/utils/file-preview";

// The markdown renderer loads when a text document opens, not with every
// file chip. `dynamic` repeats the `import()` inline: Next reads it there to
// preload the chunk of a server-rendered view.
const textPreview = lazyChunk(
  dynamic(() =>
    import("@/components/ui/document-text-preview").then(
      (module) => module.DocumentTextPreview,
    ),
  ),
  () =>
    import("@/components/ui/document-text-preview").then(
      (module) => module.DocumentTextPreview,
    ),
);
const DocumentTextPreview = textPreview.Component;

interface DocumentViewerProps {
  /** Shown above the document, such as where a file comes from. */
  banner?: ReactNode;
  /** Takes the place of the Download button, such as a menu of formats. */
  download?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string;
  fileName: string;
  /**
   * Already decided by the caller's `classifyFilePreview` call — re-deriving
   * it here from `url` alone would disagree with that decision whenever the
   * caller only recognized the file via a `fileName` fallback (e.g. an
   * extensionless URL), leaving the body empty for a dialog that already
   * committed to opening.
   */
  kind: DocumentPreviewKind;
  mediaType?: string | null;
  className?: string;
}

function DocumentTextBody({
  url,
  fileName,
}: {
  url: string;
  fileName: string;
}) {
  const t = useTranslations("Components.DocumentViewer");
  const tUi = useUiMessages();
  // Loads the renderer beside the document's fetch, not after it.
  usePreloadWhenIdle(textPreview.preload);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    status: "loading" | "loaded" | "error";
    content?: string;
  }>({ status: "loading" });

  // Plain fetch + effect rather than a data-fetching library: this viewer
  // also renders on the public /share pages, which don't mount a
  // QueryClientProvider. Cleanup below avoids the race condition that
  // exception normally guards against.
  // biome-ignore lint/correctness/useExhaustiveDependencies(attempt): incrementing attempt intentionally retries the fetch
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });

    fetch(url, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Failed to fetch document");
        return response.text();
      })
      .then((content) => setState({ status: "loaded", content }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });

    return () => controller.abort();
  }, [url, attempt]);

  const loading = (
    <div
      className="flex size-full items-center justify-center p-6"
      role="status"
      aria-label={t("loading")}
    >
      <Skeleton className="size-full max-w-2xl rounded-xl" />
    </div>
  );
  if (state.status === "loading") {
    return loading;
  }

  if (state.status === "error" || state.content === undefined) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-3 px-10 text-center">
        <FileText aria-hidden className="text-muted-foreground size-9" />
        <p className="text-muted-foreground text-sm">{t("fetchError")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAttempt((count) => count + 1)}
        >
          {tUi("retry")}
        </Button>
      </div>
    );
  }

  // The dialog header above already names this file; a second letterhead
  // here read as a nested document.
  return (
    <ChunkBoundary
      boundaryName="document-text-preview"
      chunks={[textPreview]}
      loading={loading}
    >
      <DocumentTextPreview
        title={fileName}
        content={state.content}
        showLetterhead={false}
      />
    </ChunkBoundary>
  );
}

/** Bound so a hung connection cannot pin the viewer on the loading skeleton. */
const PDF_FETCH_TIMEOUT_MS = 15_000;

/**
 * Fetch the remote PDF into a same-origin blob URL before embedding.
 *
 * Putting a remote blob-storage URL straight into an iframe inherits that
 * response's `Content-Disposition`. When the CDN forces `attachment` (wrong
 * MIME, legacy upload, or `?download=1`), the browser downloads the file
 * instead of rendering it — the chip still "opens" a viewer, but the user only
 * sees a download. Forcing `application/pdf` on a blob: URL makes the browser
 * treat it as inline preview, matching how images always work via `<img>`.
 *
 * If fetch fails (CORS, network, timeout), fall back to a direct iframe of the
 * public URL (stripped of `?download=1`) so hosts that already serve inline
 * PDFs still preview without needing CORS.
 */
function DocumentPdfBody({
  url,
  fileName,
}: {
  url: string;
  fileName: string;
}) {
  const t = useTranslations("Components.DocumentViewer");
  const [state, setState] = useState<{
    status: "loading" | "loaded";
    embedUrl?: string;
  }>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    let unmounted = false;
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, PDF_FETCH_TIMEOUT_MS);
    setState({ status: "loading" });

    const sourceUrl = stripForcedDownloadParam(url);

    void (async () => {
      try {
        const response = await fetch(sourceUrl, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Failed to fetch PDF");
        const remoteBlob = await response.blob();
        // Re-wrap so a mislabeled `application/octet-stream` still previews.
        const pdfBlob = new Blob([remoteBlob], { type: "application/pdf" });
        const nextObjectUrl = URL.createObjectURL(pdfBlob);
        if (unmounted) {
          URL.revokeObjectURL(nextObjectUrl);
          return;
        }
        objectUrl = nextObjectUrl;
        setState({ status: "loaded", embedUrl: nextObjectUrl });
      } catch {
        // Unmount: do not setState. Timeout/CORS/network: fall back so the
        // viewer is not stuck on the skeleton. Attachment-disposition hosts
        // without CORS still download (no client-side fix without a proxy).
        if (unmounted) return;
        setState({ status: "loaded", embedUrl: sourceUrl });
      } finally {
        clearTimeout(timeoutId);
      }
    })();

    return () => {
      unmounted = true;
      clearTimeout(timeoutId);
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (state.status === "loading" || !state.embedUrl) {
    return (
      <div
        className="flex size-full items-center justify-center p-6"
        role="status"
        aria-label={t("loading")}
      >
        <Skeleton className="size-full max-w-2xl rounded-xl" />
      </div>
    );
  }

  return (
    <iframe
      src={pdfEmbedUrl(state.embedUrl)}
      title={fileName}
      className="bg-card-background size-full"
    />
  );
}

function DocumentViewerBody({
  url,
  fileName,
  kind,
  mediaType,
}: {
  url: string;
  fileName: string;
  kind: DocumentPreviewKind;
  mediaType?: string | null;
}) {
  if (kind === "office") {
    const extensionHint =
      getExtensionFromUrl(fileName) || officeExtensionFromMediaType(mediaType);
    return (
      <iframe
        src={officeViewerUrl(url, extensionHint)}
        title={fileName}
        className="bg-card-background size-full"
      />
    );
  }

  if (kind === "pdf") {
    return <DocumentPdfBody url={url} fileName={fileName} />;
  }

  if (kind === "text") {
    return <DocumentTextBody url={url} fileName={fileName} />;
  }

  return null;
}

function DocumentViewerContent({
  url,
  fileName,
  kind,
  mediaType,
  banner,
  download,
}: {
  banner?: ReactNode;
  download?: ReactNode;
  url: string;
  fileName: string;
  kind: DocumentPreviewKind;
  mediaType?: string | null;
}) {
  const t = useTranslations("Components.DocumentViewer");

  return (
    <>
      <div className="border-border flex items-center justify-between gap-2 border-b py-3 pr-4 pl-4 sm:gap-3 sm:py-4 sm:pr-6 sm:pl-6">
        <div className="flex min-w-0 items-center gap-2">
          <FileText
            className="text-muted-foreground size-4 shrink-0"
            aria-hidden
          />
          <DialogTitle className="line-clamp-2 text-base font-medium wrap-anywhere">
            {fileName}
          </DialogTitle>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button
            asChild
            variant="outline"
            size="icon"
            className="size-10 sm:w-auto sm:gap-1.5 sm:px-3 md:h-8"
          >
            <a
              href={stripForcedDownloadParam(url)}
              target="_blank"
              rel="noreferrer noopener"
              aria-label={t("openInNewTab")}
              title={t("openInNewTab")}
            >
              <ExternalLink className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">{t("openInNewTab")}</span>
            </a>
          </Button>
          {download ?? (
            <Button
              asChild
              variant="outline"
              size="icon"
              className="size-10 sm:w-auto sm:gap-1.5 sm:px-3 md:h-8"
            >
              <a
                download={fileName}
                href={url}
                aria-label={t("download")}
                title={t("download")}
              >
                <Download className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{t("download")}</span>
              </a>
            </Button>
          )}
          <DialogClose asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-10 md:size-8"
              aria-label={t("close")}
              title={t("close")}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </DialogClose>
        </div>
      </div>
      <DialogDescription className="sr-only">{t("title")}</DialogDescription>
      {banner ? <div className="px-4 pt-3">{banner}</div> : null}
      <div className="h-[70dvh] min-h-0">
        <DocumentViewerBody
          key={url}
          url={url}
          fileName={fileName}
          kind={kind}
          mediaType={mediaType}
        />
      </div>
    </>
  );
}

/**
 * Popup preview for a task/chat file attachment — the same treatment as the
 * Pre-Built Task output preview (`OfferDetailDialog`): a standard, theme-aware
 * Dialog, not a full-screen lightbox.
 */
export function DocumentViewer({
  open,
  onOpenChange,
  url,
  fileName,
  kind,
  mediaType,
  className,
  banner,
  download,
}: DocumentViewerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl lg:max-w-6xl",
          className,
        )}
        data-testid="document-viewer"
      >
        <DocumentViewerContent
          key={url}
          url={url}
          fileName={fileName}
          kind={kind}
          mediaType={mediaType}
          banner={banner}
          download={download}
        />
      </DialogContent>
    </Dialog>
  );
}
