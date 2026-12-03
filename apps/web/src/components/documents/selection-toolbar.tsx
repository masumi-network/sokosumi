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
  return (
    <div
      role="toolbar"
      aria-label={props.labels.toolbar}
      className="fixed z-50 flex gap-0.5 rounded-lg border bg-popover p-1 shadow-lg"
      style={{ left: props.x, top: Math.max(8, props.y - 44) }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {buttons.map(([Icon, key, run]) => (
        <button
          key={key}
          type="button"
          aria-label={props.labels[`tool_${key}`]}
          title={props.labels[`tool_${key}`]}
          className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={run}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
