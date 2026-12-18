"use client";

import { withNetworkQuery } from "@sokosumi/utils";
import { Share } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { URL } from "url";

import { Button } from "@/components/ui/button";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";

interface ShareButtonProps {
  url: URL;
  className?: string;
  disabled?: boolean;
}

export function ShareButton({ url, className, disabled }: ShareButtonProps) {
  const t = useTranslations("Components.ShareButton");
  const network = useCoreNetwork();

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(
        withNetworkQuery(url.toString(), network === PREPROD ? PREPROD : null),
      );
      toast.success(t("linkCopied"));
    } catch {
      toast.error(t("copyError"));
    }
  };

  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      onClick={handleShare}
      className={cn(className)}
      disabled={disabled}
      aria-label={t("share")}
    >
      <Share />
    </Button>
  );
}
