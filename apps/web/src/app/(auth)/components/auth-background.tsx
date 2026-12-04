import Image from "next/image";

import AuthAside from "./auth-aside";

export const AUTH_BACKGROUND_IMAGES = [
  "/images/backgrounds/auth-bg-1.webp",
  "/images/backgrounds/auth-bg-2.webp",
  "/images/backgrounds/auth-bg-3.webp",
  "/images/backgrounds/auth-bg-4.webp",
  "/images/backgrounds/auth-bg-5.webp",
] as const;

export type AuthBackgroundImage = (typeof AUTH_BACKGROUND_IMAGES)[number];

/**
 * Match Tailwind `lg` (1024px). Below that the hero is `hidden` — size `0px` so
 * `preload` + srcset selects a near-zero candidate instead of a half-viewport
 * image that never paints on mobile.
 */
export const AUTH_BACKGROUND_SIZES = "(max-width: 1023px) 0px, 50vw" as const;

const MS_PER_DAY = 86_400_000;

/**
 * Pick one auth hero image deterministically per UTC day so `/_next/image` and
 * browser caches stay warm across visits and never swap mid-load.
 */
export function pickAuthBackgroundImage(
  now: Date | number = Date.now(),
): AuthBackgroundImage {
  const timestamp = typeof now === "number" ? now : now.getTime();
  const dayIndex = Math.floor(timestamp / MS_PER_DAY);
  const index =
    ((dayIndex % AUTH_BACKGROUND_IMAGES.length) +
      AUTH_BACKGROUND_IMAGES.length) %
    AUTH_BACKGROUND_IMAGES.length;
  return AUTH_BACKGROUND_IMAGES[index] ?? AUTH_BACKGROUND_IMAGES[0];
}

/**
 * Half-viewport auth marketing image (lg+). Server Component so the LCP src is
 * final on first HTML — no client mount swap — and `preload` + `fetchPriority`
 * elevate the hero request ahead of scripts and secondary assets.
 */
export default function AuthBackground() {
  const backgroundImage = pickAuthBackgroundImage();

  return (
    <aside
      className="relative hidden h-full w-1/2 lg:block"
      aria-labelledby="auth-aside-title"
    >
      <div className="relative size-full">
        <Image
          alt=""
          src={backgroundImage}
          fill
          preload
          fetchPriority="high"
          className="rounded-xl object-cover"
          sizes={AUTH_BACKGROUND_SIZES}
        />
        <AuthAside />
        <div className="pointer-events-none absolute top-10 right-10 z-10 xl:top-12 xl:right-12">
          <Image
            src="/images/kanji/sokosumi-logo-kanji-black.svg"
            alt="Sokosumi Kanji"
            width={1920}
            height={3991}
            className="h-9 w-auto invert"
          />
        </div>
      </div>
    </aside>
  );
}
