"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTimeout } from "@/hooks/effects/use-timeout";

/** How long the button says "Copied" before it goes back to its label. */
const COPIED_MS = 2000;

/** Copies a prepared text. The server builds the text; this only writes it to the clipboard. */
export function SeoAlertCopyButton({
  text,
  labels,
}: {
  text: string;
  labels: { copy: string; copied: string; failed: string };
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useTimeout(() => setState("idle"), state === "copied" ? COPIED_MS : null);
  async function copy() {
    setState("idle");
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        {state === "copied" ? (
          <Check aria-hidden className="size-4" />
        ) : (
          <Copy aria-hidden className="size-4" />
        )}
        {state === "copied" ? labels.copied : labels.copy}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" ? labels.copied : null}
      </span>
      <span role="alert" className="text-destructive text-sm empty:hidden">
        {state === "failed" ? labels.failed : null}
      </span>
    </div>
  );
}
