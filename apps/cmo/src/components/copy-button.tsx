"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { useTimeout } from "../hooks/effects/use-timeout";
import { writeClipboard } from "../lib/clipboard";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useTimeout(() => setCopied(null), copied ? 2000 : null);

  return (
    <>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={async () => setCopied(await writeClipboard(text))}
        aria-live="polite"
      >
        {copied ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
        {copied ? "Copied" : label}
      </button>
      {copied === false ? (
        <span className="note" role="alert">
          Couldn’t copy. Select the text and copy it manually.
        </span>
      ) : null}
    </>
  );
}
