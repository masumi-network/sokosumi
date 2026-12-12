"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { useTimeout } from "../hooks/effects/use-timeout";
import { writeClipboard } from "../lib/clipboard";

export function CopyButton({
  text,
  label,
  detail,
}: {
  text: string;
  label: string;
  detail?: string;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useTimeout(() => setCopied(null), copied ? 2000 : null);

  return (
    <>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={async () => setCopied(await writeClipboard(text))}
        aria-live="polite"
        aria-label={
          detail ? `${copied ? "Copied" : label} ${detail}` : undefined
        }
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
