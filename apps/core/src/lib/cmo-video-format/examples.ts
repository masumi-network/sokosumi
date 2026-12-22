import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { emitCoreWarning } from "@/lib/evlog";
import {
  readStudioBlobToken,
  studioDelete,
  studioPut,
} from "@/lib/image-studio/blob-store";
import { MAX_REFERENCE_SHOTS } from "./direction";

export const MAX_STORED_EXAMPLES_BYTES = 8 * 1024 * 1024;
export const MAX_FRAME_BYTES = 1024 * 1024;
const STORE_TIMEOUT_MS = 10_000;

const examplesSchema = z.object({
  formatId: z.uuid(),
  objectId: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  lengths: z
    .array(
      z.array(z.number().int().positive().max(MAX_FRAME_BYTES)).min(1).max(3),
    )
    .min(1)
    .max(MAX_REFERENCE_SHOTS),
});

export type StoredExamples = z.infer<typeof examplesSchema>;

const storedCard = z.object({ examples: examplesSchema });

export function storedExamples(card: unknown) {
  return storedCard.safeParse(card).data?.examples;
}

function pathname({ formatId, objectId }: StoredExamples) {
  return `cmo-video-formats/${formatId}/${objectId}.bin`;
}

function checksum(
  sourceDigest: string,
  lengths: number[][],
  bytes: Uint8Array,
) {
  return createHash("sha256")
    .update(sourceDigest)
    .update(JSON.stringify(lengths))
    .update(bytes)
    .digest("hex");
}

function failed(operation: string) {
  emitCoreWarning(
    { operation },
    {
      message: "Private reference examples unavailable",
      why: "The studio could not process a private video format's example frames.",
      fix: "Check the private studio store. Missing examples are extracted from the verified source on demand.",
    },
  );
}

export async function deleteExamples(
  formatId: string,
  examples: StoredExamples,
) {
  if (examples.formatId !== formatId) return;
  const token = readStudioBlobToken();
  try {
    if (!token) throw new Error("Missing private store");
    await studioDelete(pathname(examples), {
      token,
      abortSignal: AbortSignal.timeout(STORE_TIMEOUT_MS),
    });
  } catch {
    emitCoreWarning(
      { operation: "cmo_video_examples.delete", cmoVideoFormatId: formatId },
      {
        message: "Private reference cleanup failed",
        why: "The private studio store could not delete the JPEGs.",
        fix: "Check the store and remove the unreferenced examples object.",
        details: { objectId: examples.objectId },
      },
    );
  }
}

export async function storeExamples(
  formatId: string,
  sourceDigest: string,
  frames: Buffer[][],
): Promise<StoredExamples | undefined> {
  const token = readStudioBlobToken();
  if (!token || !z.uuid().safeParse(formatId).success) return;
  const lengths = frames.map((shot) => shot.map((frame) => frame.length));
  const total = lengths.flat().reduce((sum, size) => sum + size, 0);
  if (
    total > MAX_STORED_EXAMPLES_BYTES ||
    !examplesSchema.shape.lengths.safeParse(lengths).success
  )
    return;
  const bytes = Buffer.concat(frames.flat(), total);
  const examples = {
    formatId,
    objectId: randomUUID(),
    lengths,
    sha256: checksum(sourceDigest, lengths, bytes),
  };
  try {
    await studioPut(pathname(examples), bytes, {
      access: "private",
      token,
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/octet-stream",
      abortSignal: AbortSignal.timeout(STORE_TIMEOUT_MS),
    });
    return examples;
  } catch {
    failed("cmo_video_examples.store");
    await deleteExamples(formatId, examples);
    return;
  }
}

export async function loadExamples(
  card: unknown,
  sourceDigest: string,
  shots: number,
  signal: AbortSignal,
): Promise<Buffer[][] | null> {
  const examples = storedExamples(card);
  if (!examples || examples.lengths.length !== shots || !readStudioBlobToken())
    return null;
  const { lengths } = examples;
  const total = lengths.flat().reduce((sum, size) => sum + size, 0);
  if (total > MAX_STORED_EXAMPLES_BYTES) return null;
  const { readStoredAssetBytes } = await import(
    "@/services/image-studio-assets.service"
  );
  try {
    const bytes = await readStoredAssetBytes(pathname(examples), total, {
      abortSignal: AbortSignal.any([
        signal,
        AbortSignal.timeout(STORE_TIMEOUT_MS),
      ]),
    });
    signal.throwIfAborted();
    if (
      !bytes ||
      bytes.byteLength !== total ||
      checksum(sourceDigest, lengths, bytes) !== examples.sha256
    )
      return null;
    const packed = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
    let offset = 0;
    return lengths.map((shot) =>
      shot.map((size) => {
        const frame = packed.subarray(offset, offset + size);
        offset += size;
        return frame;
      }),
    );
  } catch {
    signal.throwIfAborted();
    failed("cmo_video_examples.read");
    return null;
  }
}
