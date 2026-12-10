"use client";

import { getUrlBasename } from "@sokosumi/utils";
import { type ComponentPropsWithoutRef, useState } from "react";
import { MarkdownImage } from "@/components/markdown-image";
import { cn } from "@/lib/utils";

// Client-only: its error fallback needs state, and `Markdown` renders in Server Components.
export function BareImageLink({
  href,
  children,
  className,
  sameTab,
  ...props
}: Omit<ComponentPropsWithoutRef<"a">, "href"> & {
  href: string;
  sameTab: boolean;
}) {
  const [failedHref, setFailedHref] = useState<string | null>(null);
  const failed = failedHref === href;

  return (
    <a
      href={href}
      {...props}
      className={cn(className, !failed && "inline-block")}
      {...(sameTab ? {} : { target: "_blank", rel: "noopener noreferrer" })}
    >
      {failed ? (
        children
      ) : (
        <MarkdownImage
          src={href}
          alt={getUrlBasename(href) ?? href}
          onError={() => setFailedHref(href)}
        />
      )}
    </a>
  );
}
