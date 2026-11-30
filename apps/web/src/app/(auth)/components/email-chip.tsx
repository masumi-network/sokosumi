"use client";

import { PencilIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

interface EmailChipProps {
  email: string;
  /** Back to the email step; absent when an invitation fixes the address. */
  onChange?: (() => void) | undefined;
  disabled?: boolean | undefined;
}

const CHIP_CLASS =
  "inline-flex h-9 max-w-full min-w-0 items-center gap-2 rounded-full border border-border py-1 pr-3 pl-1 text-sm";

/**
 * The address a step acts on, as a rounded chip under the step's header.
 * Pressing it goes back to change the address; an invitation's fixed address
 * is a static chip without the pencil. A long address is cut in the middle,
 * so its start and its domain stay readable, and shows whole on hover.
 */
export function EmailChip({ email, onChange, disabled }: EmailChipProps) {
  const t = useTranslations("Auth.Email.Form");
  const at = email.lastIndexOf("@");
  const content = (
    <>
      <span
        aria-hidden
        className="bg-quinary text-foreground flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium"
      >
        {email.charAt(0).toUpperCase()}
      </span>
      {/* Read whole: split spans would add a space to the address. */}
      <span className="sr-only">{email}</span>
      <span aria-hidden className="flex min-w-0 font-medium" title={email}>
        {at > 0 ? (
          <>
            <span className="min-w-0 truncate">{email.slice(0, at)}</span>
            {/* Cut only when the domain alone is wider than the chip. */}
            <span className="max-w-full shrink-0 truncate">
              {email.slice(at)}
            </span>
          </>
        ) : (
          <span className="min-w-0 truncate">{email}</span>
        )}
      </span>
    </>
  );

  // Its own inline size, so a long address is cut off instead of widening
  // the page.
  return (
    <div className="flex min-w-0 justify-center contain-inline-size">
      {onChange ? (
        <button
          type="button"
          data-testid="auth-email-chip"
          className={cn(
            CHIP_CLASS,
            "hover:bg-quinary focus-visible:ring-ring outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
          )}
          // Named by the address it shows, then what it does, so voice
          // control users can say what they see.
          disabled={disabled}
          onClick={onChange}
        >
          {content} <span className="sr-only">{t("changeEmail")}</span>
          <PencilIcon
            aria-hidden
            className="text-muted-foreground size-3.5 shrink-0"
          />
        </button>
      ) : (
        <div data-testid="auth-email-chip" className={CHIP_CLASS}>
          {content}
        </div>
      )}
    </div>
  );
}
