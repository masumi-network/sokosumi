"use client";

/**
 * PROTOTYPE, throwaway: the floating bar that flips `?variant=` on a
 * prototype page. Hidden in production builds.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { useEventListener } from "@/hooks/effects/use-event-listener";

export function PrototypeVariantSwitcher({
  variants,
  current,
}: {
  variants: ReadonlyArray<{ key: string; name: string }>;
  current: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const index = Math.max(
    0,
    variants.findIndex((v) => v.key === current),
  );

  function go(step: number) {
    const next = variants[(index + step + variants.length) % variants.length];
    if (!next) return;
    const query = new URLSearchParams(params.toString());
    query.set("variant", next.key);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  }

  useEventListener("window", "keydown", (event) => {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest("input, textarea, [contenteditable]") ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    ) {
      return;
    }
    go(event.key === "ArrowLeft" ? -1 : 1);
  });

  if (process.env.NODE_ENV === "production") return null;
  const active = variants[index];

  return (
    <div className="fixed bottom-4 left-1/2 z-[1000] flex -translate-x-1/2 items-center gap-1 rounded-full bg-black px-1.5 py-1 font-mono text-xs text-white shadow-lg ring-2 ring-yellow-300">
      <button
        type="button"
        aria-label="Previous variant"
        className="rounded-full p-1.5 hover:bg-white/15"
        onClick={() => go(-1)}
      >
        <ChevronLeft className="size-4" />
      </button>
      <span className="px-1 whitespace-nowrap">
        {active?.key} ({active?.name})
      </span>
      <button
        type="button"
        aria-label="Next variant"
        className="rounded-full p-1.5 hover:bg-white/15"
        onClick={() => go(1)}
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}
