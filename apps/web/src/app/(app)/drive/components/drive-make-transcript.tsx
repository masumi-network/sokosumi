"use client";

import {
  isTranscribableRecording,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { effectiveType } from "@/app/drive/components/drive-file-preview";
import { Button } from "@/components/ui/button";
import {
  DriveTranscriptError,
  type FileStore,
  transcribeDriveRecording,
} from "@/lib/utils/file-search.client";
import { invalidateDrive } from "@/queries/drive";

const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

function errorKey(error: unknown) {
  if (!(error instanceof DriveTranscriptError)) return "failed";
  if (error.status === 409) return "exists";
  if (error.status === 413) return "tooLarge";
  if (error.kind === "no_speech") return "noSpeech";
  return "failed";
}

/** Saves what was said in a recording as Markdown beside it. */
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
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  if (!isTranscribableRecording(effectiveType(mimeType, name))) return null;

  async function handleClick() {
    if (sizeBytes !== null && sizeBytes > VOICE_TRANSCRIPTION_MAX_BYTES) {
      toast.error(t("tooLarge", { max: MAX_MB }));
      return;
    }
    setPending(true);
    try {
      const file = await transcribeDriveRecording(pathname);
      void invalidateDrive(queryClient, store);
      toast.success(t("saved", { name: file.name }), {
        action: {
          label: t("open"),
          onClick: () => router.push(`/drive/files/${file.id}`),
        },
      });
    } catch (error) {
      toast.error(t(errorKey(error), { max: MAX_MB }));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-10 sm:w-auto sm:gap-1.5 sm:px-3 md:h-8"
      aria-label={pending ? t("pending") : t("make")}
      title={t("hint", { max: MAX_MB })}
      disabled={pending}
      onClick={handleClick}
    >
      {pending ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : (
        <FileText className="size-3.5" aria-hidden />
      )}
      <span className="hidden sm:inline">
        {pending ? t("pending") : t("make")}
      </span>
    </Button>
  );
}
