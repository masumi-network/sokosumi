import { expect, it } from "vitest";
import { chunkBody, MAX_BATCH } from "./sheet-batch";

it("keeps a small write whole and splits a large one at the limit", () => {
  expect(chunkBody({ patch: [1, 2], insert: [3] })).toEqual([
    { patch: [1, 2], insert: [3] },
  ]);
  const patch = Array.from({ length: 150 }, (_, i) => i);
  const insert = Array.from({ length: 120 }, (_, i) => i);
  const chunks = chunkBody({ patch, insert });
  expect(
    chunks.map((c) => (c.patch?.length ?? 0) + (c.insert?.length ?? 0)),
  ).toEqual([MAX_BATCH, MAX_BATCH, 70]);
  expect(chunks[0].patch).toHaveLength(100);
  expect(chunks[1].patch).toHaveLength(50);
  expect(chunks[1].insert).toHaveLength(50);
  expect(chunks.flatMap((c) => c.insert ?? [])).toEqual(insert);
});
it("sends nothing for an empty write", () => {
  expect(chunkBody({})).toEqual([]);
});
