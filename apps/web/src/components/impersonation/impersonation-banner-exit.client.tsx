"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { stopImpersonation } from "@/lib/api/admin-impersonation";
import { cn } from "@/lib/utils";

interface ImpersonationBannerExitProps {
  label: string;
  errorMessage: string;
  className?: string;
}

/** Exit control for the impersonation banner. Restores the admin session. */
export function ImpersonationBannerExit({
  label,
  errorMessage,
  className,
}: ImpersonationBannerExitProps) {
  const [isExiting, setIsExiting] = useState(false);
  const isExitingRef = useRef(false);

  async function handleExit() {
    if (isExiting || isExitingRef.current) return;
    isExitingRef.current = true;
    setIsExiting(true);
    try {
      const result = await stopImpersonation();
      if (!result.ok) {
        toast.error(result.error.message ?? errorMessage);
        return;
      }
      // Full reload: the session switched back under every client cache.
      window.location.reload();
    } catch {
      toast.error(errorMessage);
    } finally {
      isExitingRef.current = false;
      setIsExiting(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={handleExit}
      loading={isExiting}
      className={cn("shrink-0", className)}
    >
      {label}
    </Button>
  );
}
