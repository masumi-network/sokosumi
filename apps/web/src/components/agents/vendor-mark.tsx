"use client";

import type { Vendor } from "@sokosumi/core-client";
import { useState } from "react";

import { cn } from "@/lib/utils";

const VENDOR_LOGOS: Record<string, { light: string; dark: string }> = {
  sokosumi: {
    light: "/images/logos/sokosumi-logo-black.svg",
    dark: "/images/logos/sokosumi-logo-white.svg",
  },
};

interface VendorMarkProps {
  vendor: Pick<Vendor, "name" | "slug" | "logos">;
  className?: string;
  textClassName?: string;
}

function VendorLogoImages({
  lightSrc,
  darkSrc,
  alt,
  className,
  textClassName,
  isLightFailed,
  isDarkFailed,
  onLightError,
  onDarkError,
}: {
  lightSrc?: string;
  darkSrc?: string;
  alt: string;
  className?: string;
  textClassName?: string;
  isLightFailed: boolean;
  isDarkFailed: boolean;
  onLightError: () => void;
  onDarkError: () => void;
}) {
  const fallbackClassName =
    textClassName ?? "text-foreground text-sm font-semibold";

  return (
    <>
      {lightSrc && !isLightFailed ? (
        <img
          src={lightSrc}
          alt={alt}
          onError={onLightError}
          className={cn("w-auto object-contain dark:hidden", className)}
        />
      ) : (
        <span className={cn("dark:hidden", fallbackClassName)}>{alt}</span>
      )}
      {darkSrc && !isDarkFailed ? (
        <img
          src={darkSrc}
          alt={alt}
          onError={onDarkError}
          className={cn("hidden w-auto object-contain dark:block", className)}
        />
      ) : (
        <span className={cn("hidden dark:inline", fallbackClassName)}>
          {alt}
        </span>
      )}
    </>
  );
}

/**
 * Renders vendor logos when available, otherwise — or when a logo fails to
 * load — the vendor name, so a broken image never shows its alt text.
 */
export function VendorMark({
  vendor,
  className = "h-5",
  textClassName,
}: VendorMarkProps) {
  const [failedLightSrc, setFailedLightSrc] = useState<string | null>(null);
  const [failedDarkSrc, setFailedDarkSrc] = useState<string | null>(null);
  const { light, dark } = vendor.logos;
  const asset = VENDOR_LOGOS[vendor.slug];
  const lightSrc = light ?? dark ?? asset?.light;
  const darkSrc = dark ?? light ?? asset?.dark;

  const isLightFailed = !lightSrc || failedLightSrc === lightSrc;
  const isDarkFailed = !darkSrc || failedDarkSrc === darkSrc;

  if (!isLightFailed || !isDarkFailed) {
    return (
      <VendorLogoImages
        lightSrc={lightSrc}
        darkSrc={darkSrc}
        alt={vendor.name}
        className={className}
        textClassName={textClassName}
        isLightFailed={isLightFailed}
        isDarkFailed={isDarkFailed}
        onLightError={() => {
          if (lightSrc) setFailedLightSrc(lightSrc);
        }}
        onDarkError={() => {
          if (darkSrc) setFailedDarkSrc(darkSrc);
        }}
      />
    );
  }

  return (
    <span className={textClassName ?? "text-foreground text-sm font-semibold"}>
      {vendor.name}
    </span>
  );
}
