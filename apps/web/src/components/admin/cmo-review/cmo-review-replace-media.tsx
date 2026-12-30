"use client";

import type { AdminCmoReviewMediaItem } from "@sokosumi/core-client";
import { Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  createAdminCmoReviewMediaUploadAction,
  replaceAdminCmoReviewMediaAction,
} from "@/lib/actions/admin-cmo-review/action";
import {
  getUserFileUploadErrorMessage,
  uploadViaPresignedUrl,
} from "@/lib/utils/user-file-upload.client";

/** A unique name, so a new file never reuses an older one of the same name in the folder. */
function uploadName(file: File): string {
  const dot = file.name.lastIndexOf(".");
  const stem = (dot > 0 ? file.name.slice(0, dot) : file.name) || "media";
  const extension = dot > 0 ? file.name.slice(dot) : "";
  return `${stem}-${Date.now().toString(36)}${extension}`;
}

interface CmoReviewReplaceMediaProps {
  postId: string;
  reason: string;
  disabled?: boolean;
  onReplaced: (media: AdminCmoReviewMediaItem[]) => void;
}

/** Uploads an image or video into the Project's Content Studio folder and puts it on the post. */
export function CmoReviewReplaceMedia({
  postId,
  reason,
  disabled,
  onReplaced,
}: CmoReviewReplaceMediaProps) {
  const t = useTranslations("App.Admin.CmoReview.replaceMedia");
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);

  async function handleFile(file: File) {
    setProgress(0);
    try {
      const contentType = file.type || "application/octet-stream";
      const minted = await createAdminCmoReviewMediaUploadAction({
        input: {
          postId,
          filename: uploadName(file),
          contentType,
          size: file.size,
        },
      });
      if (!minted.ok) {
        toast.error(minted.error.message || t("failed"));
        return;
      }
      if (minted.value.upload) {
        await uploadViaPresignedUrl(file, contentType, minted.value.upload, {
          onUploadProgress: ({ percentage }) => setProgress(percentage),
        });
      }
      const replaced = await replaceAdminCmoReviewMediaAction({
        input: {
          postId,
          pathname: minted.value.pathname,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      if (!replaced.ok) {
        toast.error(replaced.error.message || t("failed"));
        return;
      }
      toast.success(t(replaced.value.approved ? "successApproved" : "success"));
      onReplaced(replaced.value.media);
    } catch (error) {
      toast.error(getUserFileUploadErrorMessage(error, t("failed")));
    } finally {
      setProgress(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="cmo-review-replace-media-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={progress !== null}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <Upload className="size-4" aria-hidden />
        {progress !== null
          ? t("uploading", { percent: Math.round(progress) })
          : t("button")}
      </Button>
    </>
  );
}
