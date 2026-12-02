/** Core takes at most 100 changes (patches plus inserts) in one request. */
export const MAX_BATCH = 100;

type Body = { patch?: unknown[]; insert?: unknown[] };

/** Splits one write into requests of at most MAX_BATCH changes, patches first, in order. */
export function chunkBody<B extends Body>(body: B): B[] {
  const ops = [
    ...(body.patch ?? []).map((value) => ["patch", value] as const),
    ...(body.insert ?? []).map((value) => ["insert", value] as const),
  ];
  const chunks: B[] = [];
  for (let i = 0; i < ops.length; i += MAX_BATCH) {
    const part: Body = {};
    for (const [kind, value] of ops.slice(i, i + MAX_BATCH))
      (part[kind] ??= []).push(value);
    chunks.push(part as B);
  }
  return chunks;
}
