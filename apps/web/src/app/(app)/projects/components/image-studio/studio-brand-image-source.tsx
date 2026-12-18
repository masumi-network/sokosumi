import type { DriveFileItem } from "@sokosumi/core-client";
import { HardDrive, ImagePlus, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { DriveFilePicker } from "@/components/drive/drive-file-picker";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function StudioBrandImageSource({
  label,
  logo = false,
  loading,
  onUpload,
  onSelect,
  disabledReason,
}: {
  label: string;
  logo?: boolean;
  loading: boolean;
  onUpload: () => void;
  onSelect: (file: DriveFileItem) => void;
  disabledReason: (file: DriveFileItem) => string | undefined;
}) {
  const t = useTranslations("App.Studio.BrandKit");
  const tDrive = useTranslations("App.Drive");
  const [pickerOpen, setPickerOpen] = useState(false);
  const openingPicker = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={loading}>
          <Button
            ref={trigger}
            aria-label={label}
            title={label}
            loading={loading}
            size={logo ? "icon" : "sm"}
            variant={logo ? "outline" : "ghost"}
            type="button"
          >
            <ImagePlus aria-hidden />
            {!logo && label}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          onCloseAutoFocus={(event) => {
            if (openingPicker.current) {
              event.preventDefault();
              openingPicker.current = false;
            }
          }}
        >
          <DropdownMenuItem onSelect={onUpload}>
            <Upload aria-hidden className="size-4" />
            {tDrive("uploadButton")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              openingPicker.current = true;
              setPickerOpen(true);
            }}
          >
            <HardDrive aria-hidden className="size-4" />
            {tDrive("fromDrive")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {pickerOpen && (
        <DriveFilePicker
          open
          onOpenChange={setPickerOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
          onSelect={onSelect}
          imageOptions={{
            description: logo ? t("logoFileInvalid") : t("brandFileTypes"),
            emptyMessage: t("noImages"),
            disabledReason,
          }}
        />
      )}
    </>
  );
}
