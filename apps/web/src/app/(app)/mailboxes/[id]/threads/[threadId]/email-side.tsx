import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/** The list item of an email. Not in a client module: the page calls it. */
export const elementId = (emailId: string) => `email-${emailId}`;

/** Ours sit to the right, as in a chat. */
export function threadItemClass(isOurs: boolean) {
  return cn(HOLDER_ITEM_CLASS, isOurs && "ms-6 md:ms-16");
}

/** Whose email this is: in words, with an arrow, and by where it sits. */
export function EmailSide({
  isOurs,
  label,
  children,
}: {
  isOurs: boolean;
  label: string;
  children?: ReactNode;
}) {
  const Arrow = isOurs ? ArrowUpRight : ArrowDownLeft;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <Badge variant={isOurs ? "muted" : "outline"}>
        <Arrow aria-hidden />
        {label}
      </Badge>
      {children}
    </div>
  );
}
