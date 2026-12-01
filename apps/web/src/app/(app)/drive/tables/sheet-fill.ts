const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function cycle(
  list: string[],
  source: string[],
  count: number,
): string[] | null {
  const idx = source.map((s) => list.indexOf(s.slice(0, 3).toLowerCase()));
  if (idx.some((i) => i < 0)) return null;
  const step =
    source.length > 1 ? (idx[1] - idx[0] + list.length) % list.length : 1;
  const upper = source[0] === source[0].toUpperCase() && source[0].length > 1;
  const cap = source[0][0] === source[0][0].toUpperCase();
  return Array.from({ length: count }, (_, n) => {
    const name = list[(idx[idx.length - 1] + step * (n + 1)) % list.length];
    return upper
      ? name.toUpperCase()
      : cap
        ? name[0].toUpperCase() + name.slice(1)
        : name;
  });
}

/**
 * The values that continue `source` for `count` more cells, as dragging the
 * fill handle does: numbers by their step (1,2 gives 3), weekdays, months and
 * ISO dates by theirs, anything else repeats.
 */
export function fillSeries(source: string[], count: number): string[] {
  if (!source.length || count <= 0) return [];
  const repeat = () =>
    Array.from({ length: count }, (_, n) => source[n % source.length]);
  if (source.every((s) => s.trim() !== "" && Number.isFinite(Number(s)))) {
    const nums = source.map(Number);
    const step = nums.length > 1 ? nums[1] - nums[0] : 0;
    // One number copies, as in Sheets; two or more continue the step.
    if (nums.length === 1) return repeat();
    const last = nums[nums.length - 1];
    return Array.from({ length: count }, (_, n) =>
      String(+(last + step * (n + 1)).toFixed(10)),
    );
  }
  if (source.every((s) => ISO.test(s))) {
    const ms = source.map((s) => Date.parse(`${s}T00:00:00Z`));
    if (ms.some(Number.isNaN)) return repeat();
    if (ms.length === 1) return repeat();
    const step = ms[1] - ms[0];
    return Array.from({ length: count }, (_, n) =>
      new Date(ms[ms.length - 1] + step * (n + 1)).toISOString().slice(0, 10),
    );
  }
  return cycle(DAYS, source, count) ?? cycle(MONTHS, source, count) ?? repeat();
}
