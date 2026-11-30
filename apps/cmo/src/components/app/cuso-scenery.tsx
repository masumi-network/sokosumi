/*
 * His wall: one flat drawing in his figure's box (0 to 240 square, floor at
 * 222) plus 50 either side; the stage clips what overhangs. Paper fills are
 * `--stage` (light in both themes) and ink is `--primary-foreground`, so his
 * black line always has a light ground. Nothing here is text.
 */
export function CusoWall() {
  return (
    <svg
      className="cuso-scenery"
      viewBox="-50 0 340 240"
      preserveAspectRatio="xMidYMax meet"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="ce-wall" x="-400" y="30" width="1040" height="192" />
      <path className="ce-ink" d="M-400 208h1040" />
      {/* The whiteboard. */}
      <rect
        className="ce-paper ce-ink"
        x="168"
        y="46"
        width="86"
        height="64"
        rx="3"
      />
      <path className="ce-ink" d="M178 60h40M178 72h58M178 84h28" />
      <path className="ce-ink" d="M214 98l8-8 8 8 8-12" />
      <path className="ce-ink" d="M174 114h74" />
      {/* Posts pinned up, left of him. */}
      <g transform="rotate(-6 10 60)">
        <rect
          className="ce-warn ce-ink"
          x="-16"
          y="64"
          width="40"
          height="40"
        />
        <path className="ce-ink" d="M-8 56h24M-8 66h16" />
        <circle className="ce-pin" cx="4" cy="44" r="3" />
      </g>
      <g transform="rotate(4 232 162)">
        <rect className="ce-ok ce-ink" x="212" y="134" width="40" height="36" />
        <path className="ce-ink" d="M220 148h24M220 158h12" />
        <circle className="ce-pin" cx="232" cy="138" r="3" />
      </g>
    </svg>
  );
}
