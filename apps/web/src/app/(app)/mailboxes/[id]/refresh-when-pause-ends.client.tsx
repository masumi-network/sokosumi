"use client";

import { useRouter } from "next/navigation";

import { useTimeout } from "@/hooks/effects/use-timeout";

/** So the refresh never comes just before Core lifts the pause. */
const MARGIN_MS = 1_000;

/** Reads the page again once the pause ends, and keeps what someone is writing. */
export function RefreshWhenPauseEnds({ endsInMs }: { endsInMs: number }) {
  const router = useRouter();
  useTimeout(() => router.refresh(), endsInMs + MARGIN_MS);
  return null;
}
