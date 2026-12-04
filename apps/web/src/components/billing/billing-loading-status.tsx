"use client";

import { useHasMounted } from "@/hooks/effects/use-has-mounted";

/** Says "loading" once the region is on screen, so it is announced. */
export function BillingLoadingStatus({ label }: { label: string }) {
  const hasMounted = useHasMounted();

  return (
    <div className="sr-only" role="status">
      {hasMounted ? label : null}
    </div>
  );
}
