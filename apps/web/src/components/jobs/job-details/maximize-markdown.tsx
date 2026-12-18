import { Maximize2 } from "lucide-react";
import { useTranslations } from "next-intl";

import Markdown from "@/components/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface MaximizeMarkdownProps {
  markdown: string;
  className?: string;
}

export default function MaximizeMarkdown({
  markdown,
  className,
}: MaximizeMarkdownProps) {
  const t = useTranslations("Components.Jobs.JobDetails.Output");

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("text-muted-foreground", className)}
          title={t("maximize")}
          aria-label={t("maximize")}
        >
          <Maximize2 className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="app-scrollbar flex max-h-[90dvh] max-w-[96vw] flex-col overflow-y-auto sm:max-w-[90vw]">
        <DialogHeader>
          <DialogTitle>{t("maximizeTitle")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("maximizeDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="app-scrollbar flex-grow overflow-y-auto py-2">
          <Markdown>{markdown}</Markdown>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary" type="button">
              {t("close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
