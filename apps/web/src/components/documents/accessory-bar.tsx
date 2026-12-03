"use client";

import {
  Heading2,
  IndentIncrease,
  Link2,
  List,
  ListChecks,
} from "lucide-react";
import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  const vv = window.visualViewport;
  vv?.addEventListener("resize", onChange);
  vv?.addEventListener("scroll", onChange);
  return () => {
    vv?.removeEventListener("resize", onChange);
    vv?.removeEventListener("scroll", onChange);
  };
}

/** How far the on-screen keyboard covers the layout viewport, in px. */
const keyboardHeight = () => {
  const vv = window.visualViewport;
  return vv
    ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
    : 0;
};

/** Phone only: the few edits a thumb needs, riding above the keyboard. */
export function AccessoryBar(props: {
  label: string;
  names: Record<"heading" | "list" | "task" | "link" | "indent", string>;
  onHeading(): void;
  onList(): void;
  onTask(): void;
  onLink(): void;
  onIndent(): void;
}) {
  const lift = useSyncExternalStore(subscribe, keyboardHeight, () => 0);
  const buttons = [
    [Heading2, "heading", props.onHeading],
    [List, "list", props.onList],
    [ListChecks, "task", props.onTask],
    [Link2, "link", props.onLink],
    [IndentIncrease, "indent", props.onIndent],
  ] as const;
  return (
    <div
      role="toolbar"
      aria-label={props.label}
      className="fixed inset-x-0 z-40 flex justify-around border-t bg-background px-2 py-1 sm:hidden print:hidden"
      style={{
        bottom: lift,
        paddingBottom: lift ? 4 : "max(4px, env(safe-area-inset-bottom))",
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {buttons.map(([Icon, key, run]) => (
        <button
          key={key}
          type="button"
          aria-label={props.names[key]}
          className="grid size-11 place-items-center rounded-md text-muted-foreground active:bg-accent"
          onClick={run}
        >
          <Icon className="size-5" />
        </button>
      ))}
    </div>
  );
}
