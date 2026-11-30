import type { ReactNode } from "react";

import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Catch up's one loading shape, from the route's loading shell until the
 * overview can say what it found, so the card does not change its shape on the
 * way. Not a client module: the sync loading shell renders it too.
 */
export function CatchUpPlaceholder({ children }: { children?: ReactNode }) {
  return (
    <div
      className={HOLDER_CLASS}
      data-testid="catch-up-placeholder"
      // Without a label (the sync loading shell has no i18n) it is decoration.
      aria-hidden={children ? undefined : true}
    >
      <div className={cn(HOLDER_ITEM_CLASS, "p-4 md:p-5")}>
        <div
          className="flex flex-col gap-2"
          aria-busy={children ? true : undefined}
        >
          {children}
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-4/5" />
          <Skeleton className="mt-4 h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      </div>
    </div>
  );
}
