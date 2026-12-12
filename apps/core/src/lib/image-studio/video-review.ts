import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFfmpeg } from "@/lib/ffmpeg";

export async function verifyVideoMaster(
  file: string,
  seconds: number,
  fps: number,
): Promise<void> {
  const cwd = path.dirname(file);
  await runFfmpeg(
    [
      "-xerror",
      "-protocol_whitelist",
      "file",
      "-i",
      path.resolve(file),
      "-map",
      "0:v:0",
      "-vf",
      "scale=64:36,format=gray",
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "review.gray",
      "-map",
      "0:a:0",
      "-af",
      "aresample=8000",
      "-ac",
      "1",
      "-f",
      "s16le",
      "review.pcm",
    ],
    { cwd, timeoutMs: 40000 },
  );
  const audio = await readFile(path.join(cwd, "review.pcm"));
  const picture = await readFile(path.join(cwd, "review.gray"));
  const videoSeconds = picture.length / (64 * 36 * fps);
  const audioSeconds = audio.length / 16000;
  if (
    Math.abs(videoSeconds - seconds) > 0.1 ||
    Math.abs(videoSeconds - audioSeconds) > 0.1
  )
    throw new Error("Incomplete edit or audio out of sync");
  let peak = 0;
  for (let i = 0; i < audio.length; i += 2)
    peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
  if (peak < 100) throw new Error("Silent video master");
}

export async function inspectTake(bytes: Uint8Array, aspect: "9:16" | "16:9") {
  const cwd = await mkdtemp(path.join(tmpdir(), "commercial-review-"));
  try {
    await writeFile(path.join(cwd, "take.mp4"), bytes);
    await runFfmpeg(
      [
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-i",
        "take.mp4",
        "-an",
        "-vf",
        "fps=24,scale=64:36,format=gray",
        "-frames:v",
        "120",
        "-f",
        "rawvideo",
        "frames.gray",
        "-vf",
        "fps=2,scale=320:-2,tile=5x2",
        "-frames:v",
        "1",
        "sheet.jpg",
        "-vf",
        "fps=24,select=eq(n\\,36)",
        "-frames:v",
        "1",
        "reference.png",
      ],
      { cwd, timeoutMs: 25000 },
    );
    const data = await readFile(path.join(cwd, "frames.gray"));
    const size = 64 * 36;
    if (data.length !== 120 * size) return { defect: "short take" } as const;
    let moving = 0;
    let dark = 0;
    let still = 0;
    for (let start = 0; start < data.length; start += size) {
      let difference = 0;
      let light = 0;
      for (let i = start; i < start + size; i++) {
        light += data[i]!;
        if (start) difference += Math.abs(data[i]! - data[i - size]!);
      }
      if ((light < size * 6 || light > size * 249) && ++dark > 5)
        return { defect: "blank frames" } as const;
      if (difference > size * 0.45) {
        moving++;
        still = 0;
      } else if (++still > 48) {
        return { defect: "frozen action" } as const;
      }
    }
    if (moving < 12) return { defect: "frozen action" } as const;
    const reference = await readFile(path.join(cwd, "reference.png"));
    const { default: sharp } = await import("sharp");
    const { width, height } = await sharp(reference).metadata();
    if (Math.abs(width / height - (aspect === "9:16" ? 9 / 16 : 16 / 9)) > 0.06)
      return { defect: "wrong aspect ratio" } as const;
    return {
      reference,
      sheet: await readFile(path.join(cwd, "sheet.jpg")),
      moving,
      dark,
    };
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}
