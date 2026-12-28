import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { REMAKE_FPS, REMAKE_SIZE } from "../lib/cmo-video-format/remake-cuts";
import { finalPreview } from "./remake-preview";
import { renderRemake } from "./remake-render";
import { compareEdit, inspectReference } from "./remake-source";
import catalog from "./video-references.json";

const portrait = {
  width: z.literal(REMAKE_SIZE.width),
  height: z.literal(REMAKE_SIZE.height),
};

const referenceSchema = z.strictObject({
  ...portrait,
  source: z.string().optional(),
  direction: z.string().optional(),
  fps: z.literal(REMAKE_FPS),
  totalFrames: z
    .int()
    .min(1)
    .max(120 * REMAKE_FPS),
  cutFrames: z.array(z.int().positive()).max(119),
  sha256: z.hash("sha256"),
  visuals: z
    .array(
      z.object({
        frame: z.int().nonnegative(),
        light: z.enum(["bright", "mid", "dark"]),
        peakAt: z.int().nonnegative().optional(),
      }),
    )
    .max(120)
    .optional(),
});
type Reference = z.infer<typeof referenceSchema>;

export function findReferences(group: string, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return catalog.filter(
    (item) =>
      item.group === group &&
      (group === "tiktok" || (item.seconds && item.seconds <= 120)) &&
      terms.every((term) =>
        [item.title, item.style, item.shape, item.direction, item.url]
          .join(" ")
          .toLowerCase()
          .includes(term),
      ),
  );
}

export function buildEdit(ref: Reference) {
  const { cutFrames, totalFrames } = referenceSchema.parse(ref);
  const shots = [0, ...cutFrames].map((frame, i) => {
    const frames = (cutFrames[i] ?? totalFrames) - frame;
    if (frames <= 0) throw new Error("Invalid reference timing");
    return {
      frame,
      frames,
      action: "",
      file: "",
      sourceIn: 0,
      speed: 1,
      zoom: 1,
      x: 0.5,
      y: 0.5,
    };
  });
  return { ...REMAKE_SIZE, shots, audio: "" };
}

const shotSchema = z.object({
  frame: z.int().nonnegative(),
  frames: z.int().positive(),
  action: z.string().trim().min(1).max(500),
  file: z.string().trim().min(1),
  sourceIn: z.number().nonnegative(),
  speed: z.number().min(0.5).max(2.5),
  zoom: z.number().min(1).max(3),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

async function localFile(dir: string, file: string) {
  if (isAbsolute(file) || file.split(sep).includes(".."))
    throw new Error("Use a path inside the edit folder.");
  const path = await realpath(join(dir, file));
  if (
    relative(dir, path).startsWith(".." + sep) ||
    !(await stat(path)).isFile()
  )
    throw new Error("Invalid media path.");
  return path;
}

export async function checkEdit(folder: string, ref: Reference, plan: unknown) {
  const dir = await realpath(folder);
  const expected = buildEdit(ref);
  const edit = z
    .strictObject({
      ...portrait,
      shots: z.array(z.unknown()),
      audio: z.string().optional(),
    })
    .parse(plan);
  if (edit.shots.length !== expected.shots.length)
    throw new Error("Shot count differs from the reference.");
  const hashes = new Map<string, string>();
  const used = new Map<string, Array<{ start: number; end: number }>>();
  async function media(file: string) {
    const path = await localFile(dir, file);
    let hash = hashes.get(path);
    if (!hash) {
      const hasher = createHash("sha256");
      for await (const chunk of createReadStream(path)) hasher.update(chunk);
      hash = hasher.digest("hex");
      hashes.set(path, hash);
    }
    if (hash === ref.sha256)
      throw new Error("The original cannot be replacement media.");
    return { path, hash };
  }
  const shots = [];
  for (const [i, target] of expected.shots.entries()) {
    const raw = edit.shots[i];
    const timing = z
      .object({ frame: z.number(), frames: z.number() })
      .safeParse(raw).data;
    if (timing?.frame !== target.frame || timing.frames !== target.frames)
      throw new Error(`Shot ${i + 1} has changed timing.`);
    const shot = shotSchema.safeParse(raw).data;
    if (!shot)
      throw new Error(
        `Check shot ${i + 1}. Supply an action, clip, offset, speed, zoom and crop.`,
      );
    const { path, hash } = await media(shot.file);
    const spans = used.get(hash) ?? [];
    const start = shot.sourceIn;
    const end = start + (shot.frames * shot.speed) / ref.fps;
    if (
      spans.some(
        (span) => Math.max(span.start, start) + 1e-7 < Math.min(span.end, end),
      )
    )
      throw new Error(`Shot ${i + 1} overlaps an earlier take.`);
    spans.push({ start, end });
    used.set(hash, spans);
    shots.push({ ...shot, file: path });
  }
  const audio = edit.audio ? (await media(edit.audio)).path : undefined;
  return {
    shots,
    ...REMAKE_SIZE,
    totalFrames: ref.totalFrames,
    audio,
    output: join(dir, "final.mp4"),
  };
}

export async function videoRemake(args: string[]) {
  const [command, input, folder] = args;
  if (command === "find" && input) {
    const words = args.slice(2);
    const page = words.at(-1)?.match(/^--page=([1-9]\d*)$/);
    const offset = page ? (Number(page[1]) - 1) * 12 : 0;
    if (page) words.pop();
    return findReferences(input, words.join(" ")).slice(offset, offset + 12);
  }
  if (command === "plan" && input && folder) {
    const dir = resolve(folder);
    const entry = catalog.find(
      (row) =>
        row.url === input ||
        (/^\d+$/.test(input) && row.url.endsWith("/" + input)),
    );
    if (entry?.seconds && entry.seconds > 120)
      throw new Error("Use a section up to 120 seconds.");
    const target = entry?.url ?? input;
    const reference = await inspectReference(target);
    const edit = buildEdit(reference);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "reference.json"),
      JSON.stringify({
        ...reference,
        source: target,
        direction: entry?.direction,
      }),
      { flag: "wx" },
    );
    await writeFile(join(dir, "edit.json"), JSON.stringify(edit), {
      flag: "wx",
    });
    return {
      source: target,
      direction: entry?.direction,
      fps: reference.fps,
      width: reference.width,
      height: reference.height,
      totalFrames: reference.totalFrames,
      shots: edit.shots.length,
      cutFrames: reference.cutFrames,
    };
  }
  if ((command === "render" || command === "check") && input) {
    const dir = resolve(input);
    const ref = referenceSchema.parse(
      JSON.parse(await readFile(join(dir, "reference.json"), "utf8")),
    );
    const edit = await checkEdit(
      dir,
      ref,
      JSON.parse(await readFile(join(dir, "edit.json"), "utf8")),
    );
    let previewFrames: number[] | undefined;
    if (command === "render") {
      await renderRemake(edit);
      const sheet = await finalPreview(edit.output, ref);
      await writeFile(join(dir, "final.preview.jpg"), sheet.bytes);
      previewFrames = sheet.frames;
    }
    const review =
      command === "render" && ref.visuals
        ? await compareEdit(edit.output, { ...ref, visuals: ref.visuals })
        : undefined;
    return {
      shots: edit.shots.length,
      frames: edit.totalFrames,
      seconds: edit.totalFrames / ref.fps,
      review,
      preview: command === "render" ? "final.preview.jpg" : undefined,
      previewFrames,
      output: command === "render" ? edit.output : undefined,
    };
  }
  throw new Error(
    "Use find GROUP [words], plan SOURCE NEW_FOLDER, check FOLDER or render FOLDER.",
  );
}
