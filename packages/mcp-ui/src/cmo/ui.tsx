import { ArrowRight } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { SkeletonShape } from "../shell/BrandedShell.tsx";

/**
 * CMO.xyz's primitives (apps/cmo/design-system.md). Every action button
 * stands on the 3px Iris shadow (`cmo-button` in cmo.css); the one that
 * answers the view's question is bold with a trailing arrow, once per view.
 */
export function CmoButton({
  primary = false,
  small = false,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  primary?: boolean;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      className={`cmo-button ${primary ? "font-bold" : ""} ${small ? "text-xs" : ""} ${className}`}
      {...props}
    >
      {children}
      {primary && <ArrowRight aria-hidden="true" />}
    </button>
  );
}

/** A quiet text action (design-system.md, Buttons: Text): underlined, no line, no shadow. */
export function TextButton({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`text-muted hover:text-foreground focus-visible:outline-foreground inline-flex min-h-11 cursor-pointer items-center text-xs underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-35 ${className}`}
      {...props}
    />
  );
}

/** A count: an ink pill with inverted text (design-system.md, Pill). */
export function Count({ children }: { children: ReactNode }) {
  return (
    <span className="bg-foreground text-background rounded-md px-1.5 py-px text-xs font-semibold tabular-nums">
      {children}
    </span>
  );
}

/** A section head: h2 at 16/20 600 (design-system.md, Type). */
export function SectionHead({
  id,
  children,
  aside,
}: {
  id: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <h2 id={id} className="text-base leading-5 font-semibold">
        {children}
      </h2>
      {aside}
    </div>
  );
}

/** The flat panel with CMO's one thin line (design-system.md, Card). */
export function Panel({
  labelledBy,
  className = "",
  children,
}: {
  labelledBy?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className={`border-line bg-card flex flex-col gap-3 rounded-md border p-4 ${className}`}
    >
      {children}
    </section>
  );
}

/** Loading, as grey bars in the shape of what is coming. */
export function CmoSkeleton({
  shape = "detail",
  label,
}: {
  shape?: SkeletonShape;
  label: string;
}) {
  const bar = "bg-surface rounded-md motion-safe:animate-pulse";
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">{label}</span>
      <div className={`${bar} h-3 w-1/4`} />
      <div className={`${bar} h-7 w-3/4`} />
      <div className={`${bar} h-4 w-2/5`} />
      {[0, 1].map((key) => (
        <div
          key={`${shape}-${key}`}
          className="border-border flex flex-col gap-3 rounded-md border p-4"
        >
          <div className={`${bar} h-4 w-1/3`} />
          <div className={`${bar} h-4 w-4/5`} />
        </div>
      ))}
    </div>
  );
}

/** A state (error, empty, person step) as one flat card, title then body. */
export function CmoState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="border-line bg-card flex flex-col items-start gap-1 rounded-md border p-5">
      <h1 className="text-base leading-5 font-semibold">{title}</h1>
      <p className="text-muted max-w-[44ch] text-sm">{body}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
