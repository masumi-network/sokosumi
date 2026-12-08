"use client";

import {
  isTranscribableRecording,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Captions, Check, Copy, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { MAX_TEXT_PREVIEW_BYTES } from "@/app/drive/components/drive-file-preview";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDriveFilePreviewText } from "@/hooks/effects/use-drive-file-preview-text";
import { useClipboard } from "@/hooks/use-clipboard";
import { contentUrl } from "@/lib/utils/drive-file-list.client";
import {
  DriveTranscriptError,
  type FileStore,
  fetchDriveTranscript,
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
  /** Bumped when the file is replaced in place; null right after a save. */
  revision: number | null;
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
      ? {
          status: "exists",
          file: { ...error.file, sizeBytes: null, revision: null },
        }
      : { status: "error", key: "taken" };
  if (error.status === 413) return { status: "error", key: "tooLarge" };
  if (error.kind === "no_speech") return { status: "error", key: "noSpeech" };
  return { status: "error", key: "failed" };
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
  const [state, setState] = useState<TranscriptState>({ status: "idle" });
  const transcribable = isTranscribableRecording(mimeType, name);
  // Core finds it by the recording's exact stored path, so a shown name
  // that differs from the stored one (or `Call.m4a` beside `call.m4a`)
  // never decides which transcript shows.
  const lookup = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.transcript(store, pathname)),
    queryFn: ({ signal }) => fetchDriveTranscript(pathname, signal),
    enabled: transcribable,
  });
  if (!transcribable) return null;

  const found = lookup.data
    ? {
        id: lookup.data.id,
        name: lookup.data.name,
        sizeBytes: lookup.data.sizeBytes,
        revision: lookup.data.contentRevision,
      }
    : null;
  const result =
    state.status === "saved" || state.status === "exists" ? state : null;
  // Fresh catalog data for the same file beats the save response: it knows
  // the revision, so a replaced transcript is read again.
  const file = result && result.file.id !== found?.id ? result.file : found;

  return (
    <>
      {file ? (
        <TranscriptPanel
          key={`${file.id}:${file.revision}`}
          file={file}
          store={store}
        />
      ) : lookup.isPending ? (
        <Panel heading={t("title")}>
          <div className="flex flex-col gap-2 p-4" aria-hidden>
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </Panel>
      ) : lookup.isError ? (
        <Panel heading={t("title")}>
          <div className="flex flex-col items-start gap-3 p-4">
            <p className="text-sm text-pretty" role="alert">
              {t("lookupFailed")}
            </p>
            <Button
              type="button"
              variant="outline"
              loading={lookup.isFetching}
              onClick={() => void lookup.refetch()}
            >
              {t("retry")}
            </Button>
          </div>
        </Panel>
      ) : (
        <EmptyPanel
          pathname={pathname}
          sizeBytes={sizeBytes}
          store={store}
          state={state}
          onStateChange={setState}
        />
      )}
      {/* Mounted throughout, so a save or a found transcript is announced. */}
      <p className="sr-only" role="status">
        {result ? t(result.status, { name: result.file.name }) : null}
      </p>
    </>
  );
}

/** No transcript yet: what Transcribe does, and why it failed. */
function EmptyPanel({
  pathname,
  sizeBytes,
  store,
  state,
  onStateChange: setState,
}: {
  pathname: string;
  sizeBytes: number | null;
  store: FileStore;
  state: TranscriptState;
  onStateChange: (state: TranscriptState) => void;
}) {
  const t = useTranslations("App.Drive.Transcript");
  const queryClient = useQueryClient();
  const hintId = useId();
  const tooLarge =
    sizeBytes !== null && sizeBytes > VOICE_TRANSCRIPTION_MAX_BYTES;
  const pending = state.status === "pending";

  async function handleTranscribe() {
    setState({ status: "pending" });
    try {
      const saved = await transcribeDriveRecording(pathname);
      void invalidateDrive(queryClient, store);
      setState({
        status: "saved",
        file: { ...saved, sizeBytes: null, revision: null },
      });
    } catch (error) {
      setState(stateFromError(error));
    }
  }

  return (
    <Panel heading={t("title")}>
      <div className="flex flex-col items-start gap-3 p-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">
            {pending ? t("pending") : t("empty")}
          </p>
          <p id={hintId} className="text-muted-foreground text-sm text-pretty">
            {pending
              ? t("pendingHint")
              : tooLarge
                ? t("tooLarge", { max: MAX_MB })
                : t("hint", { max: MAX_MB })}
          </p>
        </div>
        <Button
          type="button"
          loading={pending}
          // Loading keeps focus on the button; this makes it look unavailable.
          className={pending ? "opacity-50" : undefined}
          disabled={tooLarge}
          aria-describedby={hintId}
          onClick={handleTranscribe}
        >
          <Captions className="size-4" aria-hidden />
          {t("make")}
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
}: {
  file: TranscriptFile;
  store: FileStore;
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
              className="h-10 lg:h-8"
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
          <Button asChild variant="outline" size="sm" className="h-10 lg:h-8">
            <Link href={`/drive/files/${file.id}`}>
              <ExternalLink className="size-3.5" aria-hidden />
              {t("openInFiles")}
            </Link>
          </Button>
        </>
      }
    >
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
