// The avatar originals had rounded corners, and the tracer kept them as small shapes in the canvas
// corners. A square tile or still shows them as specks once the animal is scaled or moved.
// `scripts/strip-avatar-corners.ts` cuts them out of `bases.ts`; the avatar test keeps them out.

/** A subpath (`M…`) that sits wholly in one corner of a `w`-wide canvas. */
export function isCornerPiece(piece: string, w: number): boolean {
  const n = (piece.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (n.length < 2) return false;
  const xs = n.filter((_, i) => i % 2 === 0);
  const ys = n.filter((_, i) => i % 2 === 1);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const edge = 40;
  return (
    x1 - x0 < w / 4 &&
    y1 - y0 < w / 4 &&
    (x0 < edge || x1 > w - edge) &&
    (y0 < edge || y1 > w - edge)
  );
}

/** A shape without its corner pieces; "" when nothing else is left, so shape indices hold. */
export function withoutCornerPieces(shape: string, w: number): string {
  const d = / d="([^"]+)"/.exec(shape);
  if (!d?.[1]) return shape;
  const pieces = d[1].split(/(?=M)/);
  const kept = pieces.filter((piece) => !isCornerPiece(piece, w));
  if (kept.length === pieces.length) return shape;
  return kept.length ? shape.replace(d[0], ` d="${kept.join("")}"`) : "";
}
