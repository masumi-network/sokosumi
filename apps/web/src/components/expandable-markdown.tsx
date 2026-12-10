"use client";

import { useState } from "react";
import type { Components } from "react-markdown";
import { COLLAPSED_FADE_CLASS } from "@/components/collapsed-fade-class";
import Markdown from "@/components/markdown";
import { MarkdownClippedContext } from "@/components/markdown-clipped-context";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useResizeObserver } from "@/hooks/effects/use-resize-observer";
import { cn } from "@/lib/utils";

const LINE_CLAMP = 5;

interface ExpandableMarkdownProps {
  content: string;
  className?: string;
  expandLabel: string;
  collapseLabel: string;
  fadeClassName?: string;
  highlightTerm?: string;
  /** Starts already expanded — e.g. a Completed event's summary should be
   * readable without an extra click. */
  defaultOpen?: boolean;
  /** Replaces Markdown elements; keep the object stable, it is part of the render memo. */
  components?: Components;
}

export function ExpandableMarkdown({
  content,
  className,
  expandLabel,
  collapseLabel,
  fadeClassName,
  highlightTerm,
  defaultOpen = false,
  components,
}: ExpandableMarkdownProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [isExpandable, setIsExpandable] = useState(false);
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(
    null,
  );

  useResizeObserver(
    contentElement,
    () => {
      if (!contentElement) {
        return;
      }
      const fullHeight = contentElement.scrollHeight;
      // When expanded, clientHeight equals full content, so overflow would
      // always read false. Compare against the clamped height we'd use when
      // collapsed so Collapse can still appear for defaultOpen long content.
      let collapsedHeight = contentElement.clientHeight;
      if (open) {
        const lineHeight = Number.parseFloat(
          getComputedStyle(contentElement).lineHeight,
        );
        if (Number.isFinite(lineHeight) && lineHeight > 0) {
          collapsedHeight = lineHeight * LINE_CLAMP;
        }
      }
      setIsExpandable(fullHeight > collapsedHeight + 1);
    },
    {
      immediate: true,
      resetKey: `${content}\0${open}`,
    },
  );

  const shouldFade = !open && isExpandable;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="relative">
        <CollapsibleContent forceMount>
          <div
            ref={setContentElement}
            style={!open ? { maxHeight: `${LINE_CLAMP}lh` } : undefined}
            className={cn(
              !open && "overflow-hidden",
              !open && "line-clamp-5",
              shouldFade && COLLAPSED_FADE_CLASS,
            )}
          >
            <MarkdownClippedContext value={shouldFade}>
              <Markdown
                className={className}
                highlightTerm={highlightTerm}
                components={components}
              >
                {content}
              </Markdown>
            </MarkdownClippedContext>
          </div>
        </CollapsibleContent>

        {shouldFade ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-x-0 bottom-0 flex h-12 items-end justify-center bg-linear-to-b from-transparent",
              fadeClassName ?? "to-background",
            )}
          >
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className="bg-popover hover:bg-background pointer-events-auto h-7 rounded-full px-3 text-xs font-semibold"
              >
                {expandLabel}
              </Button>
            </CollapsibleTrigger>
          </div>
        ) : null}
      </div>

      {open && isExpandable ? (
        <div className="mt-2 flex justify-center">
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="outline"
              className="h-7 rounded-full px-3 text-xs font-semibold"
            >
              {collapseLabel}
            </Button>
          </CollapsibleTrigger>
        </div>
      ) : null}
    </Collapsible>
  );
}
