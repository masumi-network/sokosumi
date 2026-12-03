export interface OutlineHeading {
  line: number;
  level: number;
  text: string;
}

/** ATX headings outside code fences, with 1-based line numbers. */
export function documentOutline(text: string): OutlineHeading[] {
  const out: OutlineHeading[] = [];
  let fence = false;
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) out.push({ line: i + 1, level: m[1]!.length, text: m[2]! });
  });
  return out;
}
