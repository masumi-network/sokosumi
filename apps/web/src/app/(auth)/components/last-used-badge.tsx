import { cn } from "@/lib/utils";

/**
 * Marks the sign-in method used last: a pill over the button's top-right
 * border. It is drawn out of flow, so a marked row is exactly as tall as the
 * others and the stack never moves. The holder must be `relative` and must not
 * clip (a pending button's bar clips, so it sits one level further in).
 *
 * Screen readers hear the label once, from `LastUsedName` in the button.
 */
export function LastUsedBadge({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "bg-background text-foreground border-border pointer-events-none absolute -top-2 right-3 z-10 rounded-full border px-2 py-[3px] text-2xs leading-none font-medium whitespace-nowrap",
        className,
      )}
    >
      {label}
    </span>
  );
}

/** The badge's label for screen readers, appended to the button's name. */
export function LastUsedName({ label }: { label: string }) {
  return <span className="sr-only">{` (${label})`}</span>;
}
