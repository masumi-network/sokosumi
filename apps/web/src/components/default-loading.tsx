"use client";

import { Loader2 } from "lucide-react";

import { useUiMessages } from "@/components/ui/use-ui-messages";
import { cn } from "@/lib/utils";

interface DefaultLoadingProps {
  className?: string;
}

export default function DefaultLoading({ className }: DefaultLoadingProps) {
  const tUi = useUiMessages();

  return (
    <div
      role="status"
      aria-label={tUi("loading")}
      className={cn(
        "flex h-full min-h-[300px] items-center justify-center",
        className,
      )}
    >
      <Loader2 className="mr-2 size-8 animate-spin motion-reduce:animate-pulse" />
    </div>
  );
}
