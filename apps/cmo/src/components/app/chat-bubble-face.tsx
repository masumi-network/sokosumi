"use client";

import { useId, useRef } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";

const EYES = [
  {
    side: "l",
    cx: 212,
    cy: 252,
    rx: 62,
    ry: 80,
    pupil: { cx: 230, cy: 280, r: 38 },
  },
  {
    side: "r",
    cx: 337,
    cy: 245,
    rx: 66,
    ry: 88,
    pupil: { cx: 342, cy: 272, r: 40 },
  },
] as const;

/**
 * Cuso's face drawn in parts, for the chat bubble only: brows, eyes, pupils
 * and mouth move on their own, so he can blink, look at the pointer, squint
 * when pressed and grin. Everywhere else his face is the picture
 * (`CusoFace`), which this follows line for line.
 */
export function ChatBubbleFace() {
  const id = useId();
  const face = useRef<SVGSVGElement>(null);
  const frame = useRef(0);

  // His pupils follow a mouse anywhere on the page, a little further the
  // further away it is. Touch has no pointer to follow.
  useEventListener("window", "pointermove", (event) => {
    if (event.pointerType === "touch" || frame.current) return;
    const { clientX, clientY } = event;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const element = face.current;
      if (!element) return;
      const box = element.getBoundingClientRect();
      const dx = clientX - (box.left + box.width / 2);
      const dy = clientY - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(distance / 240, 1);
      element.style.setProperty(
        "--look-x",
        ((dx / distance) * reach).toFixed(3),
      );
      element.style.setProperty(
        "--look-y",
        ((dy / distance) * reach).toFixed(3),
      );
    });
  });

  return (
    <svg
      ref={face}
      className="cuso-face cuso-face-live"
      viewBox="0 0 512 512"
      width={36}
      height={36}
      aria-hidden="true"
    >
      <defs>
        {EYES.map((eye) => (
          <clipPath key={eye.side} id={`${id}-${eye.side}`}>
            <ellipse cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} />
          </clipPath>
        ))}
      </defs>
      <path
        className="cf-skin"
        strokeWidth="9"
        strokeLinejoin="round"
        d="M64 8H448A56 56 0 0 1 504 64V360A56 56 0 0 1 448 416H212L124 504V416H64A56 56 0 0 1 8 360V64A56 56 0 0 1 64 8Z"
      />
      <g transform="translate(0 -36)">
        <g
          className="cf-ink"
          fill="none"
          strokeWidth="15"
          strokeLinecap="round"
        >
          <g className="cf-brows">
            <path d="M138 146 Q158 128 186 126" />
            <path d="M328 106 Q350 102 366 114" />
          </g>
          <g className="cf-mouth">
            <path className="cf-grin" d="M128 354 Q250 432 376 344" />
            <path d="M106 340 Q114 356 132 354" />
          </g>
        </g>
        <path
          className="cf-mouth-open cf-black"
          d="M140 356 Q252 472 368 346 Q252 410 140 356 Z"
        />
        {EYES.map((eye) => (
          <g key={eye.side} className={`cf-eye cf-eye-${eye.side}`}>
            <ellipse
              cx={eye.cx}
              cy={eye.cy}
              rx={eye.rx}
              ry={eye.ry}
              className="cf-white"
            />
            <g clipPath={`url(#${id}-${eye.side})`}>
              <g className="cf-pupil">
                <circle
                  cx={eye.pupil.cx}
                  cy={eye.pupil.cy}
                  r={eye.pupil.r}
                  className="cf-black"
                />
                <circle
                  cx={eye.pupil.cx - eye.pupil.r + 4}
                  cy={eye.pupil.cy - 6}
                  r="11"
                  className="cf-white"
                />
                <circle
                  cx={eye.pupil.cx - eye.pupil.r + 10}
                  cy={eye.pupil.cy + 20}
                  r="9"
                  className="cf-white"
                />
              </g>
              <rect
                className="cf-lid cf-black"
                x={eye.cx - eye.rx}
                y={eye.cy - 32}
                width={eye.rx * 2}
                height="36"
              />
            </g>
            <ellipse
              className="cf-outline"
              cx={eye.cx}
              cy={eye.cy}
              rx={eye.rx}
              ry={eye.ry}
              fill="none"
              strokeWidth="15"
            />
          </g>
        ))}
      </g>
    </svg>
  );
}
