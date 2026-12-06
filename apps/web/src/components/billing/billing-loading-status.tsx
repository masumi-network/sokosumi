"use client";

import { useState } from "react";

import { useTimeout } from "@/hooks/effects/use-timeout";

/**
 * Mounts empty and says "loading" on the next tick: a live region that
 * changes is announced, one that arrives with its text may not be.
 */
export function BillingLoadingStatus({ label }: { label: string }) {
  const [text, setText] = useState("");
  useTimeout(() => setText(label), 0);

  return (
    <div className="sr-only" role="status">
      {text}
    </div>
  );
}
