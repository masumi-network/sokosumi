"use client";

import { ArrowDownLeft, ArrowUpRight, ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { cn } from "@/lib/utils";

const elementId = (emailId: string) => `email-${emailId}`;

/**
 * Brings the reader to one email when the thread opens, and only then: mail
 * that arrives later must not take the focus from a reply being written. Null
 * opens it at the top; render it then too, or a later id would count as first.
 */
export function OpenAtEmail({ emailId }: { emailId: string | null }) {
  const [id] = useState(() => emailId && elementId(emailId));
  const email = () => (id ? document.getElementById(id) : null);
  useFocusWhen(() => email()?.querySelector("summary"), id !== null, {
    preventScroll: true,
  });
  useScrollIntoViewWhen(email, id !== null, { block: "start" });
  return null;
}

/** Ours sit to the right, as in a chat. */
export function threadItemClass(isOurs: boolean) {
  return cn(HOLDER_ITEM_CLASS, isOurs && "ms-6 md:ms-16");
}

/** Whose email this is: in words, with an arrow, and by where it sits. */
export function EmailSide({
  id,
  isOurs,
  label,
  children,
}: {
  id?: string;
  isOurs: boolean;
  label: string;
  children?: ReactNode;
}) {
  const Arrow = isOurs ? ArrowUpRight : ArrowDownLeft;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <Badge id={id} variant={isOurs ? "muted" : "outline"}>
        <Arrow aria-hidden />
        {label}
      </Badge>
      {children}
    </div>
  );
}

interface ThreadEmailProps {
  emailId: string;
  isOurs: boolean;
  /** "Sent by us" or "Received". */
  sideLabel: string;
  /** Who of us wrote it. Outside the summary: it may hold a button. */
  author: ReactNode;
  /** Counts once: marking the thread read must not fold what is on screen. */
  isInitiallyOpen: boolean;
  /** Always visible: who sent it, and where replies go when that differs. */
  header: ReactNode;
  /** A line of the text, while folded. */
  preview: string;
  children: ReactNode;
}

/** One email of a thread, folded or open. */
export function ThreadEmail({
  emailId,
  isOurs,
  sideLabel,
  author,
  isInitiallyOpen,
  header,
  preview,
  children,
}: ThreadEmailProps) {
  const [isOpen, setIsOpen] = useState(isInitiallyOpen);
  const sideId = `${elementId(emailId)}-side`;

  return (
    <li
      id={elementId(emailId)}
      className={cn(threadItemClass(isOurs), "scroll-mt-4")}
    >
      <div className="px-4 pt-4">
        <EmailSide id={sideId} isOurs={isOurs} label={sideLabel}>
          {author}
        </EmailSide>
      </div>
      {/* <details>: "Find in page" also opens a folded email. */}
      <details
        open={isOpen}
        onToggle={(event) => setIsOpen(event.currentTarget.open)}
        className="group/email"
      >
        <summary
          aria-describedby={sideId}
          className="focus-visible:ring-ring flex cursor-pointer list-none items-start gap-2 rounded-lg px-4 pt-2 pb-4 text-sm outline-none focus-visible:ring-2 [&::-webkit-details-marker]:hidden"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            {header}
            {isOpen ? null : (
              <span dir="auto" className="text-muted-foreground truncate">
                {preview}
              </span>
            )}
          </span>
          <ChevronDown
            aria-hidden
            className="text-muted-foreground mt-0.5 size-4 shrink-0 transition-transform group-open/email:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div className="flex flex-col gap-3 px-4 pb-4">{children}</div>
      </details>
    </li>
  );
}
