"use client";

import {
  isTranscribableRecording,
  transcriptName,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Captions, Check, Copy, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import {
  contentUrl,
  MAX_TEXT_PREVIEW_BYTES,
} from "@/app/drive/components/drive-file-preview";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClipboard } from "@/hooks/effects/use-clipboard";
import { useDriveFilePreviewText } from "@/hooks/effects/use-drive-file-preview-text";
import {
  DriveTranscriptError,
  type FileStore,
  fetchFolderFile,
  transcribeDriveRecording,
} from "@/lib/utils/file-search.client";
import {
  driveQueryKeys,
  invalidateDrive,
  splitDriveQueryKey,
} from "@/queries/drive";
import { useScopedQuery } from "@/queries/scoped-queries";

const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

type ErrorKey = "taken" | "noSpeech" | "tooLarge" | "failed";

interface TranscriptFile {
  id: string;
  name: string;
  /** Unknown right after a save; small then, as one recording's words are. */
  sizeBytes: number | null;
}

type TranscriptState =
  | { status: "idle" | "pending" }
  | { status: "saved" | "exists"; file: TranscriptFile }
  | { status: "error"; key: ErrorKey };

function stateFromError(error: unknown): TranscriptState {
  if (!(error instanceof DriveTranscriptError))
    return { status: "error", key: "failed" };
  if (error.status === 409)
    return error.file
      ? { status: "exists", file: { ...error.file, sizeBytes: null } }
      : { status: "error", key: "taken" };
  if (error.status === 413) return { status: "error", key: "tooLarge" };
  if (error.kind === "no_speech") return { status: "error", key: "noSpeech" };
  return { status: "error", key: "failed" };
}

/** `drive/<kind>/<owner>/Calls/a.m4a` → `Calls`, as Drive search takes it. */
function folderOf(pathname: string): string {
  return pathname.split("/").slice(3, -1).join("/");
}

/**
 * Under a recording in the Files viewer: what was said, read from the
 * `<recording> transcript.md` beside it, with Copy and Open in Files. With
 * no transcript yet, Transcribe saves one there and shows it in place, so
 * the reader never leaves the recording.
 */
export function DriveMakeTranscript({
  pathname,
  name,
  mimeType,
  sizeBytes,
  store,
}: {
  pathname: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  store: FileStore;
}) {
  const t = useTranslations("App.Drive.Transcript");
  const queryClient = useQueryClient();
  const [state, setState] = useState<TranscriptState>({ status: "idle" });
  const hintId = useId();
  const transcribable = isTranscribableRecording(mimeType, name);
  const folder = folderOf(pathname);
  const target = transcriptName(name);
  const lookup = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.folderFile(store, folder, target)),
    queryFn: ({ signal }) =>
      fetchFolderFile({ store, folder, name: target, signal }),
    enabled: transcribable,
  });
  if (!transcribable) return null;

  const found = lookup.data
    ? {
        id: lookup.data.id,
        name: lookup.data.displayName,
        sizeBytes: lookup.data.sizeBytes ?? null,
      }
    : null;
  const file =
    state.status === "saved" || state.status === "exists" ? state.file : found;

  if (file)
    return (
      <TranscriptPanel
        key={file.id}
        file={file}
        store={store}
        savedNow={state.status === "saved"}
      />
    );
  if (lookup.isPending)
    return (
      <Panel heading={t("title")}>
        <div className="flex flex-col gap-2 p-4" aria-hidden>
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </Panel>
    );

  const tooLarge =
    sizeBytes !== null && sizeBytes > VOICE_TRANSCRIPTION_MAX_BYTES;

  async function handleTranscribe() {
    setState({ status: "pending" });
    try {
      const saved = await transcribeDriveRecording(pathname);
      void invalidateDrive(queryClient, store);
      setState({ status: "saved", file: { ...saved, sizeBytes: null } });
    } catch (error) {
      setState(stateFromError(error));
    }
  }

  return (
    <Panel heading={t("title")}>
      <div className="flex flex-col items-start gap-3 p-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{t("empty")}</p>
          <p id={hintId} className="text-muted-foreground text-sm text-pretty">
            {tooLarge
              ? t("tooLarge", { max: MAX_MB })
              : t("hint", { max: MAX_MB })}
          </p>
        </div>
        <Button
          type="button"
          loading={state.status === "pending"}
          disabled={tooLarge}
          aria-describedby={hintId}
          onClick={handleTranscribe}
        >
          <Captions className="size-4" aria-hidden />
          {state.status === "pending" ? t("pending") : t("make")}
        </Button>
        {state.status === "error" ? (
          <p
            className="text-semantic-destructive text-sm text-pretty"
            role="alert"
          >
            {t(state.key, { max: MAX_MB })}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

/** The transcript's surface: a titled card, the same as a folder's README. */
function Panel({
  heading,
  detail,
  actions,
  children,
}: {
  heading: string;
  detail?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="bg-card-background w-full self-stretch rounded-lg border"
      data-testid="drive-recording-transcript"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <h3 id={headingId} className="text-sm font-medium">
            {heading}
          </h3>
          {detail ? (
            <span className="text-muted-foreground truncate text-xs">
              {detail}
            </span>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function TranscriptPanel({
  file,
  store,
  savedNow,
}: {
  file: TranscriptFile;
  store: FileStore;
  savedNow: boolean;
}) {
  const t = useTranslations("App.Drive.Transcript");
  const readable =
    file.sizeBytes === null || file.sizeBytes <= MAX_TEXT_PREVIEW_BYTES;
  const text = useDriveFilePreviewText(
    readable,
    contentUrl({ resourceId: file.id, store }),
  );
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("copied"),
    copyErrorMessage: t("copyFailed"),
  });
  const ready = readable && text.kind === "ready";

  return (
    <Panel
      heading={t("title")}
      detail={file.name}
      actions={
        <>
          {ready ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-10 md:h-8"
              onClick={() => void copy(text.text.trimEnd())}
            >
              {copied ? (
                <Check className="size-3.5" aria-hidden />
              ) : (
                <Copy className="size-3.5" aria-hidden />
              )}
              {t("copy")}
            </Button>
          ) : null}
          <Button asChild variant="outline" size="sm" className="h-10 md:h-8">
            <Link href={`/drive/files/${file.id}`}>
              <ExternalLink className="size-3.5" aria-hidden />
              {t("openInFiles")}
            </Link>
          </Button>
        </>
      }
    >
      {savedNow ? (
        <p className="sr-only" role="status">
          {t("saved", { name: file.name })}
        </p>
      ) : null}
      {ready ? (
        // Focusable so a keyboard can scroll a long transcript.
        <div
          role="region"
          aria-label={t("text")}
          tabIndex={0}
          className="bg-background max-h-[40dvh] overflow-y-auto overscroll-contain rounded-b-lg px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none"
        >
          {text.text.trimEnd()}
        </div>
      ) : readable && text.kind === "loading" ? (
        <div className="flex flex-col gap-2 p-4" aria-hidden>
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ) : (
        <p className="text-muted-foreground p-4 text-sm text-pretty">
          {readable ? t("loadFailed") : t("tooLong")}
        </p>
      )}
    </Panel>
  );
}
