"use client";

import { Bold, Code, Heading2, Italic, Link2, Quote } from "lucide-react";

export function SelectionToolbar(props: {
  x: number;
  y: number;
  labels: Record<string, string>;
  onBold(): void;
  onItalic(): void;
  onCode(): void;
  onLink(): void;
  onHeading(): void;
  onQuote(): void;
}) {
  const buttons = [
    [Bold, "bold", props.onBold],
    [Italic, "italic", props.onItalic],
    [Code, "code", props.onCode],
    [Link2, "link", props.onLink],
    [Heading2, "heading", props.onHeading],
    [Quote, "quote", props.onQuote],
  ] as const;
  const estimatedWidth = 264;
  const maxLeft =
    typeof window === "undefined"
      ? props.x
      : Math.max(8, window.innerWidth - estimatedWidth - 8);
  const left = Math.max(8, Math.min(props.x, maxLeft));

  return (
    <div
      role="toolbar"
      aria-label={props.labels.toolbar}
      className="fixed z-50 flex max-w-[calc(100vw-16px)] gap-0.5 rounded-lg border bg-popover p-1 shadow-lg"
      style={{ left, top: Math.max(8, props.y - 48) }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {buttons.map(([Icon, key, run]) => (
        <button
          key={key}
          type="button"
          aria-label={props.labels[`tool_${key}`]}
          title={props.labels[`tool_${key}`]}
          className="grid size-10 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
          onClick={run}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
