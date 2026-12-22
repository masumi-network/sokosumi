import { beforeEach, describe, expect, it, vi } from "vitest";

import { deleteExamples, loadExamples, storeExamples } from "./examples";

const studio = vi.hoisted(() => ({
  studioPut: vi.fn(),
  studioDelete: vi.fn(),
  readStudioBlobToken: vi.fn(),
  readStoredAssetBytes: vi.fn(),
}));
vi.mock("@/lib/image-studio/blob-store", () => studio);
vi.mock("@/services/image-studio-assets.service", () => studio);

const ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const OTHER = "01a111e2-9c09-7180-9552-44161a45e89e";
const DIGEST = "b".repeat(64);

describe("private format examples", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    studio.readStudioBlobToken.mockReturnValue("local-test-only");
  });

  it("uses a separate immutable object per attempt and refuses foreign cleanup", async () => {
    const frames = [[Buffer.from("one")], [Buffer.from("two")]];
    const first = await storeExamples(ID, DIGEST, frames);
    const second = await storeExamples(ID, DIGEST, frames);
    expect(first?.objectId).not.toBe(second?.objectId);
    await deleteExamples(OTHER, first!);
    expect(studio.studioDelete).not.toHaveBeenCalled();
    await deleteExamples(ID, second!);
    expect(studio.studioDelete).toHaveBeenCalledWith(
      studio.studioPut.mock.calls[1]![0],
      expect.any(Object),
    );
  });

  it("verifies the source, grouping and bytes before accepting stored frames", async () => {
    const frames = [[Buffer.from("one")], [Buffer.from("two")]];
    const examples = await storeExamples(ID, DIGEST, frames);
    const signal = new AbortController().signal;
    studio.readStoredAssetBytes.mockResolvedValue(Buffer.from("onetwo"));
    expect(await loadExamples({ examples }, DIGEST, 2, signal)).toEqual(frames);
    expect(
      await loadExamples({ examples }, "a".repeat(64), 2, signal),
    ).toBeNull();
    expect(
      await loadExamples(
        { examples: { ...examples, lengths: [[4], [2]] } },
        DIGEST,
        2,
        signal,
      ),
    ).toBeNull();
    studio.readStoredAssetBytes.mockResolvedValue(Buffer.from("forged"));
    expect(await loadExamples({ examples }, DIGEST, 2, signal)).toBeNull();
  });

  it("never looks up an untrusted path or an oversized manifest", async () => {
    const examples = { formatId: ID, objectId: OTHER, sha256: DIGEST };
    const signal = new AbortController().signal;
    await loadExamples(
      { examples: { ...examples, objectId: "../other", lengths: [[4]] } },
      DIGEST,
      1,
      signal,
    );
    await loadExamples(
      { examples: { ...examples, lengths: Array(9).fill([1024 * 1024]) } },
      DIGEST,
      9,
      signal,
    );
    expect(studio.readStoredAssetBytes).not.toHaveBeenCalled();
  });

  it("skips the cache without a private token and when it exceeds its byte budget", async () => {
    studio.readStudioBlobToken.mockReturnValueOnce(undefined);
    expect(
      await storeExamples(ID, DIGEST, [[Buffer.from("one")]]),
    ).toBeUndefined();
    const shot = [Buffer.alloc(1024 * 1024)];
    expect(
      await storeExamples(ID, DIGEST, Array(9).fill(shot)),
    ).toBeUndefined();
    expect(studio.studioPut).not.toHaveBeenCalled();
  });
});
