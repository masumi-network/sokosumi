"use client";

import {
  isReadableImage,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, ScanText } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { toolbarButtonClassName } from "@/components/ui/image-viewer";
import {
  DriveTranscriptError,
  type FileStore,
  transcribeDriveRecording,
} from "@/lib/utils/file-search.client";
import { invalidateDrive } from "@/queries/drive";

const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

function errorKey(error: unknown) {
  if (!(error instanceof DriveTranscriptError)) return "failed";
  if (error.status === 409) return "taken";
  if (error.status === 413) return "tooLarge";
  if (error.kind === "no_speech") return "noText";
  return "failed";
}

/**
 * In the image viewer: save the text in a photo, screenshot or scan as
 * `<image> text.md` beside it, then open that file. Files Search and Soko
 * Bot read the text file; they cannot read the image.
 */
export function ReadImageText({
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
  const t = useTranslations("App.Drive.ImageText");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  // Core names the text file and picks the reader from the stored file
  // name, so an image stored without a readable extension is not offered.
  const storedName = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!isReadableImage(mimeType, name) || !isReadableImage(null, storedName))
    return null;
  const label = pending ? t("pending") : t("make");

  async function handleClick() {
    if (sizeBytes !== null && sizeBytes > VOICE_TRANSCRIPTION_MAX_BYTES) {
      toast.error(t("tooLarge", { max: MAX_MB }));
      return;
    }
    setPending(true);
    try {
      const file = await transcribeDriveRecording(pathname);
      void invalidateDrive(queryClient, store);
      toast.success(t("saved", { name: file.name, image: name }));
      router.push(`/drive/files/${file.id}`);
    } catch (error) {
      if (error instanceof DriveTranscriptError && error.file) {
        toast.info(t("exists", { name: error.file.name }));
        router.push(`/drive/files/${error.file.id}`);
        return;
      }
      toast.error(t(errorKey(error), { max: MAX_MB }));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      type="button"
      aria-label={label}
      title={label}
      loading={pending}
      className={toolbarButtonClassName}
      size="icon"
      variant="ghost"
      onClick={handleClick}
    >
      {/* The loading bar is clipped by the round toolbar button, so the icon
          spins too: progress shows at the trigger. */}
      {pending ? (
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      ) : (
        <ScanText className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}
