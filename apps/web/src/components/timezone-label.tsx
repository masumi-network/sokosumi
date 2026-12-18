"use client";

import { useLocale } from "next-intl";
import { useRef, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatTimezoneLabel } from "@/lib/schedules/timezones";

interface TimezoneLabelProps {
  timeZone: string;
  at: Date;
  variant?: "full" | "short";
}

export function TimezoneLabel({
  timeZone,
  at,
  variant = "full",
}: TimezoneLabelProps) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const closedByPointerDownRef = useRef(false);
  const full = formatTimezoneLabel(timeZone, locale, at);
  if (variant === "full") return <span>{full}</span>;

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onPointerDown={() => {
            closedByPointerDownRef.current = open;
          }}
          onClick={(event) => {
            // Prevent Radix TooltipTrigger's default close-on-click so tap/click
            // works on touch devices where hover and focus-open are unavailable.
            event.preventDefault();
            if (closedByPointerDownRef.current) {
              closedByPointerDownRef.current = false;
              return;
            }
            setOpen((current) => !current);
          }}
          className="cursor-help whitespace-nowrap underline decoration-dotted underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
        >
          {formatTimezoneLabel(timeZone, locale, at, "short")}
        </button>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}
