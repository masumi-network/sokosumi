"use client";

import { useRouter } from "next/navigation";
import { useEventListener } from "@/hooks/effects/use-event-listener";

/** Mailbox pages read fresh on window focus (spec, UI). */
export function RefreshOnFocus() {
  const router = useRouter();
  useEventListener("window", "focus", () => router.refresh());
  return null;
}
