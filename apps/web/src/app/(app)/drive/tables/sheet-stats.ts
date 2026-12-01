/** The Sheets status-bar sum: numbers only, so text in the range is ignored. */
export function selectionStats(texts: string[]) {
  const nums = texts
    .map((text) => text.trim())
    .filter((text) => text !== "" && Number.isFinite(Number(text)))
    .map(Number);
  if (!nums.length) return null;
  const sum = nums.reduce((total, n) => total + n, 0);
  return {
    count: nums.length,
    sum,
    average: sum / nums.length,
    min: Math.min(...nums),
    max: Math.max(...nums),
  };
}
