"use client";

import Image from "next/image";
import { useCallback, useState } from "react";

import { cn } from "@/lib/utils";

import { LOGO_SIZE, type LogoSize, logoHeight } from "./agent-vendor-size";

// brightness(0) then invert(n) paints every pixel the muted text grey:
// #525252 in light, #a3a3a3 in dark.
const LOGO_CLASS =
  "w-auto object-contain object-left brightness-0 invert-[0.32] dark:invert-[0.64] transition-opacity duration-150";

/**
 * Who makes a marketplace agent. The author logo comes first, as the old
 * gallery showed it: an admin override usually sets only the logo, and the
 * registry's author name under it is often a placeholder.
 */
export function AgentVendor({
  logo,
  label,
  alt,
  size = "md",
}: {
  logo: string | null;
  label: string;
  alt: string;
  size?: LogoSize;
}) {
  const [imageState, setImageState] = useState<{
    logo: string | null;
    ratio: number | null;
    failed: boolean;
  }>({ logo, ratio: null, failed: false });

  const ratio = imageState.logo === logo ? imageState.ratio : null;
  const failed = imageState.logo === logo ? imageState.failed : false;

  const handleImageRef = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image || !image.complete || image.naturalHeight <= 0) {
        return;
      }
      const nextRatio = image.naturalWidth / image.naturalHeight;
      setImageState((prev) =>
        prev.logo === logo && prev.ratio === nextRatio && !prev.failed
          ? prev
          : { logo, ratio: nextRatio, failed: false },
      );
    },
    [logo],
  );

  // A logo that never loads falls back to the name, so the line is never empty.
  if (!logo || failed) {
    return <span className="min-w-0 truncate">{label}</span>;
  }
  const height = ratio ? logoHeight(ratio, size) : LOGO_SIZE[size].min;
  return (
    <Image
      key={logo}
      ref={handleImageRef}
      src={logo}
      alt={alt}
      width={LOGO_SIZE[size].maxWidth}
      height={LOGO_SIZE[size].max}
      unoptimized
      onLoad={(event) => {
        const image = event.currentTarget;
        if (image.naturalHeight > 0) {
          setImageState({
            logo,
            ratio: image.naturalWidth / image.naturalHeight,
            failed: false,
          });
        }
      }}
      onError={() => setImageState({ logo, ratio: null, failed: true })}
      style={{ height, maxWidth: LOGO_SIZE[size].maxWidth }}
      className={cn(LOGO_CLASS, !ratio && "opacity-0")}
    />
  );
}
