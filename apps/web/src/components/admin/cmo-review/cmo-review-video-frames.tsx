"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

const FRAME_COUNT = 5;

function frameTimes(duration: number | null): number[] {
  if (!duration || !Number.isFinite(duration)) return [0.1];
  return Array.from(
    { length: FRAME_COUNT },
    (_, index) => (duration * (index + 0.5)) / FRAME_COUNT,
  );
}

function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * A strip of stills across a video so a reviewer sees the whole cut at a
 * glance; a still plays the video from there.
 */
export function CmoReviewVideoFrames({ url }: { url: string }) {
  const t = useTranslations("App.Admin.CmoReview.frames");
  const [duration, setDuration] = useState<number | null>(null);
  const [playFrom, setPlayFrom] = useState<number | null>(null);

  /** Metadata can load before hydration, when no listener is attached yet. */
  function readLoadedDuration(video: HTMLVideoElement | null) {
    if (video && video.readyState >= 1) readDuration(video);
  }

  function readDuration(video: HTMLVideoElement) {
    if (duration === null) setDuration(video.duration);
  }

  if (playFrom !== null) {
    return (
      <video
        src={`${url}#t=${playFrom.toFixed(1)}`}
        controls
        autoPlay
        playsInline
        className="bg-muted border-border max-h-96 w-full rounded-lg border object-contain"
      />
    );
  }

  return (
    <div
      data-testid="cmo-review-video-frames"
      className="grid max-w-md grid-cols-5 gap-1.5"
    >
      {frameTimes(duration).map((time) => (
        <button
          key={time}
          type="button"
          onClick={() => setPlayFrom(time)}
          aria-label={t("play", { time: clock(time) })}
          className="group bg-muted border-border focus-visible:ring-ring relative aspect-[9/16] overflow-hidden rounded-md border focus-visible:ring-2 focus-visible:outline-none"
        >
          <video
            src={`${url}#t=${time.toFixed(1)}`}
            preload="metadata"
            muted
            playsInline
            tabIndex={-1}
            ref={readLoadedDuration}
            onLoadedMetadata={(event) => readDuration(event.currentTarget)}
            className="pointer-events-none size-full object-cover"
          />
          <span className="bg-background/80 text-foreground text-2xs absolute right-1 bottom-1 flex items-center gap-0.5 rounded px-1 tabular-nums">
            <Play className="size-2.5" aria-hidden />
            {clock(time)}
          </span>
        </button>
      ))}
    </div>
  );
}
