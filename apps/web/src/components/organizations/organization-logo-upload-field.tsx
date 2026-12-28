"use client";

import { ORGANIZATION_LOGO_MAX_SIZE_BYTES } from "@sokosumi/utils";
import { Building2, CloudUpload, Loader2, X } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { FileUpload, FileUploadTrigger } from "@/components/ui/file-upload";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import { ORGANIZATION_LOGO_ACCEPT } from "@/lib/constants/organization-logo";
import { cn } from "@/lib/utils";

export interface OrganizationLogoUploadLabels {
  fileTooLarge: string;
  fileTypeNotAccepted: string;
  maxFilesExceeded: string;
  previewAlt: string;
  remove: string;
  replace: string;
  upload: string;
  uploadError: string;
}

interface OrganizationLogoUploadFieldProps {
  /** MIME accept list; defaults to organization logo types. */
  accept?: string;
  disabled: boolean;
  /** Empty-state icon; defaults to Building2 for organization logos. */
  fallbackIcon?: ReactNode;
  isRemoving?: boolean;
  isUploading: boolean;
  labels: OrganizationLogoUploadLabels;
  logoValue: string;
  /** Max bytes; defaults to organization logo limit. */
  maxSize?: number;
  onPendingLogoFilesChange: (files: File[]) => void;
  onRemove?: () => void;
  onUpload: (files: File[]) => void | Promise<void>;
  pendingLogoFiles: File[];
  /**
   * Paint the preview on the ground the logo is made for, whatever the page
   * theme: a light-mode logo on light, a dark-mode logo on dark. Unset, the
   * preview follows the theme.
   */
  previewSurface?: "light" | "dark";
  showRemoveButton?: boolean;
}

// The on-media and media-ground steps hold one value in both themes.
const PREVIEW_SURFACE_CLASS = {
  light: "bg-on-media",
  dark: "bg-media-ground",
} as const;

function translateFileRejectMessage(
  message: string | undefined,
  labels: OrganizationLogoUploadLabels,
  tUi: ReturnType<typeof useUiMessages>,
): string {
  if (message === tUi("fileUploadTooLarge")) {
    return labels.fileTooLarge;
  }

  if (message === tUi("fileUploadTypeNotAccepted")) {
    return labels.fileTypeNotAccepted;
  }

  if (message === tUi("fileUploadMaxFiles", { max: 1 })) {
    return labels.maxFilesExceeded;
  }

  return message ?? labels.uploadError;
}

export function OrganizationLogoUploadField({
  accept = ORGANIZATION_LOGO_ACCEPT,
  disabled,
  fallbackIcon,
  isRemoving = false,
  isUploading,
  labels,
  logoValue,
  maxSize = ORGANIZATION_LOGO_MAX_SIZE_BYTES,
  onPendingLogoFilesChange,
  onRemove,
  onUpload,
  pendingLogoFiles,
  previewSurface,
  showRemoveButton = Boolean(logoValue),
}: OrganizationLogoUploadFieldProps) {
  const tUi = useUiMessages();
  const surfaceClass = previewSurface && PREVIEW_SURFACE_CLASS[previewSurface];
  return (
    <div className="max-w-24">
      <FileUpload
        value={pendingLogoFiles}
        onValueChange={onPendingLogoFilesChange}
        accept={accept}
        maxFiles={1}
        maxSize={maxSize}
        multiple={false}
        disabled={disabled}
        onAccept={onUpload}
        onFileReject={(_file, message) => {
          toast.error(translateFileRejectMessage(message, labels, tUi));
        }}
      >
        <div className="relative size-24">
          <FileUploadTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={logoValue ? labels.replace : labels.upload}
              className={cn(
                "group bg-muted focus-visible:ring-ring focus-visible:inset-ring-1 focus-visible:inset-ring-ring relative size-full cursor-pointer overflow-hidden rounded-lg border transition-opacity outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60",
                surfaceClass,
              )}
            >
              <Avatar className="size-full rounded-none">
                <AvatarImage
                  src={logoValue || undefined}
                  alt={labels.previewAlt}
                  className={cn("object-contain", surfaceClass && "p-3")}
                />
                <AvatarFallback
                  className={cn(
                    "bg-muted text-muted-foreground rounded-none",
                    surfaceClass,
                  )}
                >
                  {fallbackIcon ?? <Building2 className="size-8" />}
                </AvatarFallback>
              </Avatar>
              <div
                className={cn(
                  "absolute inset-0 flex flex-col items-center justify-center gap-1 bg-scrim px-2 text-on-media transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
                  isUploading ? "opacity-100" : "opacity-0",
                )}
              >
                {isUploading ? (
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-pulse" />
                ) : (
                  <CloudUpload className="size-4" />
                )}
                <span className="text-center text-xs leading-tight">
                  {logoValue ? labels.replace : labels.upload}
                </span>
              </div>
            </button>
          </FileUploadTrigger>

          {showRemoveButton && onRemove ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onRemove();
              }}
              aria-label={labels.remove}
              disabled={disabled || isRemoving}
              className={cn(
                "bg-background text-muted-foreground press hover:bg-muted hover:text-foreground",
                "focus-visible:ring-ring hit-area absolute -top-2 -right-2 z-10 flex size-6 items-center justify-center rounded-full border shadow-sm",
                "outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50",
              )}
            >
              {isRemoving ? (
                <Loader2 className="size-3 animate-spin motion-reduce:animate-pulse" />
              ) : (
                <X className="size-3.5" strokeWidth={2.5} />
              )}
            </button>
          ) : null}
        </div>
      </FileUpload>
    </div>
  );
}
