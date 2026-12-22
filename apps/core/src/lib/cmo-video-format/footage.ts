import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readFfmpegLog } from "@/lib/ffmpeg";
import { tryTakeHeavySlot } from "@/lib/heavy-work";
import { withJobTempDir } from "@/lib/temp-space";
import { parseProbeLog, saveReference } from "./probe";
import { REFERENCE_INPUT } from "./remake-cuts";

/** One tile per two seconds. A director needs the brand footage as well as the reference. */
export async function brandFootagePreviews(
  videos: Readonly<Record<string, Buffer>>,
  signal: AbortSignal,
) {
  const sheets: { name: string; data: Buffer; durationSec: number }[] = [];
  if (!Object.keys(videos).length) return sheets;
  const slot = tryTakeHeavySlot();
  if (!slot) return sheets;
  try {
    for (const [name, bytes] of Object.entries(videos).slice(0, 2)) {
      signal.throwIfAborted();
      const sheet = await withJobTempDir("brand-film-sheet", async (cwd) => {
        const file = await saveReference(bytes, cwd);
        const log = await readFfmpegLog(
          [
            ...REFERENCE_INPUT,
            "-t",
            "24",
            "-i",
            file,
            "-map",
            "0:v:0",
            "-an",
            "-vf",
            "fps=1/2:round=up,scale=160:256:force_original_aspect_ratio=decrease,pad=160:256:(ow-iw)/2:(oh-ih)/2,tile=4x3:padding=2",
            "-frames:v",
            "1",
            "sheet.jpg",
          ],
          { cwd, timeoutMs: 8000 },
        );
        return {
          name,
          data: await readFile(join(cwd, "sheet.jpg"), { signal }),
          durationSec: parseProbeLog(log).durationSec,
        };
      }).catch(() => null);
      if (sheet) sheets.push(sheet);
    }
    return sheets;
  } finally {
    slot.release();
  }
}
