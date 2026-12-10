"use client";

import { Bookmark, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { saveToSokosumiBookmarklet } from "@/app/tasks/utils/save-to-sokosumi-bookmarklet";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { copyTextWithToast } from "@/hooks/use-clipboard";

interface SaveFromBrowserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * Hands out the "Save to Sokosumi" bookmark: drag it to the bookmarks bar,
 * or copy its code into a new bookmark where there is no bar to drag to.
 */
export function SaveFromBrowserDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: SaveFromBrowserDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <SaveFromBrowserContent />
      </DialogContent>
    </Dialog>
  );
}

function SaveFromBrowserContent() {
  const t = useTranslations("App.Tasks.SaveFromBrowser");
  const bookmarklet = () => saveToSokosumiBookmarklet(window.location.origin);
  // Shown once copying fails, so the code can still be selected by hand.
  const [code, setCode] = useState<string | null>(null);

  return (
    <>
      {/* Left-aligned on phones too: the steps below read left-aligned. */}
      <DialogHeader className="text-left">
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <ol className="list-decimal space-y-4 ps-5 text-sm">
        <li className="space-y-2">
          <p>{t("dragStep")}</p>
          <Button variant="outline" asChild>
            <a
              // React blocks `javascript:` in href, so the ref swaps the
              // bookmark code in over this plain fallback.
              href="/tasks"
              ref={(link) => link?.setAttribute("href", bookmarklet())}
              draggable
              onClick={(event) => {
                event.preventDefault();
                toast.info(t("dragHint"));
              }}
            >
              <Bookmark className="size-4" aria-hidden />
              {t("bookmarkName")}
            </a>
          </Button>
          <p className="text-muted-foreground">{t("barHint")}</p>
        </li>
        <li>{t("useStep")}</li>
      </ol>
      <div className="space-y-2 border-t pt-4 text-sm">
        <p className="text-muted-foreground">{t("copyHint")}</p>
        <Button
          variant="outline"
          onClick={async () => {
            const copied = await copyTextWithToast(bookmarklet(), {
              copySuccessMessage: t("copied"),
              copyErrorMessage: t("copyError"),
            });
            if (!copied) setCode(bookmarklet());
          }}
        >
          <Copy className="size-4" aria-hidden />
          {t("copy")}
        </Button>
        {code ? (
          <Input
            readOnly
            value={code}
            aria-label={t("codeLabel")}
            // Focus shows on the border alone, as form fields do.
            className="font-mono focus-visible:ring-0"
            onFocus={(event) => event.currentTarget.select()}
            autoFocus
          />
        ) : null}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button>{t("done")}</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
