import type { StudioProductPhoto } from "@sokosumi/core-client";
import {
  isStudioLogoMime,
  resolveUserUploadContentType,
  STUDIO_LOGO_MIME_TYPES,
} from "@sokosumi/utils";
import { ImagePlus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useRef } from "react";
import { toast } from "sonner";

import { ROOM_COMPOSER_TOOL_BUTTON_CLASSNAME } from "@/components/chat/room-message-composer";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth/auth.client";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";

export const MAX_PHOTO_MIB = 12;

export function StudioProductPhotoControl({
  photo,
  uploading,
  onUploadingChange,
  onPhotoChange,
  addLabel,
  iconOnly = false,
  renderAddButton,
}: {
  photo: StudioProductPhoto | null;
  uploading: boolean;
  onUploadingChange: (uploading: boolean) => void;
  onPhotoChange: (photo: StudioProductPhoto | null) => void;
  addLabel?: string;
  iconOnly?: boolean;
  renderAddButton?: (openUpload: () => void) => ReactNode;
}) {
  const t = useTranslations("App.Studio");
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadingRef = useRef(false);

  async function handlePhoto(file: File) {
    if (uploading || uploadingRef.current) return;
    const mime = resolveUserUploadContentType(file.name, file.type);
    if (!mime || !isStudioLogoMime(mime) || file.size === 0) {
      toast.error(t("productPhotoType"));
      return;
    }
    if (file.size > MAX_PHOTO_MIB * 1024 * 1024) {
      toast.error(t("productPhotoSize", { size: MAX_PHOTO_MIB }));
      return;
    }

    uploadingRef.current = true;
    onUploadingChange(true);
    try {
      const { data } = await authClient.getSession();
      if (!data) throw new Error("No active session for product photo upload");
      const result = await uploadDriveFile(
        file,
        driveStoreForActiveWorkspace(data.session.activeOrganizationId ?? null),
      );
      if (!result.resourceId) throw new Error("Product photo not finalized");
      onPhotoChange({ id: result.resourceId, name: file.name });
    } catch (error) {
      toast.error(
        isDriveFileUploadDuplicate(error)
          ? t("productPhotoDuplicate")
          : t("productPhotoFailed"),
      );
    } finally {
      uploadingRef.current = false;
      onUploadingChange(false);
    }
  }

  return (
    <div className="flex max-w-full min-w-0 shrink-0 items-center gap-1">
      <input
        accept={STUDIO_LOGO_MIME_TYPES.join(",")}
        aria-label={addLabel ?? t("productPhoto")}
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void handlePhoto(file);
        }}
        ref={inputRef}
        type="file"
      />
      {photo ? (
        <>
          <span
            className="max-w-28 truncate text-xs sm:max-w-40"
            title={photo.name}
          >
            {photo.name}
          </span>
          <Button
            aria-label={t("removeProductPhoto")}
            onClick={() => onPhotoChange(null)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X aria-hidden />
          </Button>
        </>
      ) : renderAddButton ? (
        renderAddButton(() => inputRef.current?.click())
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              className={
                iconOnly ? ROOM_COMPOSER_TOOL_BUTTON_CLASSNAME : undefined
              }
              loading={uploading}
              onClick={() => inputRef.current?.click()}
              size={iconOnly ? "icon" : "sm"}
              type="button"
              variant="ghost"
            >
              <ImagePlus aria-hidden />
              <span
                className={
                  iconOnly ? "sr-only" : addLabel ? undefined : "max-sm:sr-only"
                }
              >
                {addLabel ?? t("addProductPhoto")}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{addLabel ?? t("addProductPhoto")}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
