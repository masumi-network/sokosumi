"use client";

import {
  isTranscribableRecording,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Captions, FileText } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DriveTranscriptError,
  type FileStore,
  transcribeDriveRecording,
} from "@/lib/utils/file-search.client";
import { invalidateDrive } from "@/queries/drive";

const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

type ErrorKey = "taken" | "noSpeech" | "tooLarge" | "failed";

type TranscriptState =
  | { status: "idle" | "pending" }
  | { status: "saved" | "exists"; file: { id: string; name: string } }
  | { status: "error"; key: ErrorKey };

function stateFromError(error: unknown): TranscriptState {
  if (!(error instanceof DriveTranscriptError))
    return { status: "error", key: "failed" };
  if (error.status === 409)
    return error.file
      ? { status: "exists", file: error.file }
      : { status: "error", key: "taken" };
  if (error.status === 413) return { status: "error", key: "tooLarge" };
  if (error.kind === "no_speech") return { status: "error", key: "noSpeech" };
  return { status: "error", key: "failed" };
}

/**
 * Under a recording in the Files viewer: saves what was said as Markdown
 * beside it, then links to that file. Everything happens inside the viewer,
 * so the result stays readable and reachable while the dialog is open.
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
  if (!isTranscribableRecording(mimeType, name)) return null;

  const tooLarge =
    sizeBytes !== null && sizeBytes > VOICE_TRANSCRIPTION_MAX_BYTES;

  async function handleTranscribe() {
    setState({ status: "pending" });
    try {
      const file = await transcribeDriveRecording(pathname);
      void invalidateDrive(queryClient, store);
      setState({ status: "saved", file });
    } catch (error) {
      setState(stateFromError(error));
    }
  }

  if (state.status === "saved" || state.status === "exists") {
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-sm text-pretty" role="status">
          {state.status === "saved"
            ? t("saved", { name: state.file.name })
            : t("exists", { name: state.file.name })}
        </p>
        <Button asChild>
          <Link href={`/drive/files/${state.file.id}`}>
            <FileText className="size-4" aria-hidden />
            {t("open")}
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <Button
        type="button"
        variant="outline"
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
      <p id={hintId} className="text-muted-foreground text-xs text-pretty">
        {tooLarge ? t("tooLarge", { max: MAX_MB }) : t("hint", { max: MAX_MB })}
      </p>
    </div>
  );
}
