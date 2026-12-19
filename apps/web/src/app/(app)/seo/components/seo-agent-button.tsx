"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SeoAgentOrb } from "./seo-chat-turn";

/** The agent's mark on a control that hands a question to it: its own face, small and still. */
export function SeoAgentIcon({ className }: { className?: string }) {
  return (
    <SeoAgentOrb interactive={false} className={cn("size-5", className)} />
  );
}

/**
 * A button that opens the chat with a question for the SEO agent. Every one of them has this one look, so the
 * reader knows before the click that the agent answers: an outline button with the agent's face.
 */
export function SeoAgentButton({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={cn("max-sm:min-h-11", className)}
      {...props}
    >
      <SeoAgentIcon />
      {children}
    </Button>
  );
}
