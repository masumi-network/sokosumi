"use client";

import { useState } from "react";

import { type CusoArt, type CusoClip, CusoPicture } from "./cuso";

export interface CusoVideoProps {
  clip: CusoClip;
  fallback: CusoArt;
  alt?: string;
  size?: number;
  className?: string;
  /** Keep stage fluid inside its parent box (used on the sidebar stage). */
  fluid?: boolean;
}

/**
 * Animated transparent Cuso video with a theme-aware SVG fallback while the
 * stream wakes up or when reduced motion is active. Zero client effects:
 * native looping `<video key={clip}>` + `onPlaying` handoff + CSS transitions.
 */
export function CusoVideo({
  clip,
  fallback,
  alt = "",
  size = 180,
  className,
  fluid = false,
}: CusoVideoProps) {
  const [playingClip, setPlayingClip] = useState<CusoClip | null>(null);
  const ready = playingClip === clip;

  return (
    <span
      className={["cuso-video-stage", className].filter(Boolean).join(" ")}
      data-clip={clip}
      data-playing={ready ? "" : undefined}
      style={fluid ? undefined : { width: size, height: size }}
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
    >
      <video
        key={clip}
        className="cuso-video"
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden="true"
        onPlaying={() => setPlayingClip(clip)}
        onTimeUpdate={() => {
          if (playingClip !== clip) setPlayingClip(clip);
        }}
      >
        <source
          src={`/cuso/anim/cuso-${clip}.mov`}
          type='video/mp4; codecs="hvc1"'
        />
        <source src={`/cuso/anim/cuso-${clip}.webm`} type="video/webm" />
      </video>
      <CusoPicture
        art={fallback}
        alt={alt}
        size={fluid ? undefined : size}
        className="cuso-video-fallback"
      />
    </span>
  );
}
