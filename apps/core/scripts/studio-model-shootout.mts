import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import sharp from "sharp";
import {
  casesFile,
  fixtures,
  gatewayAuthMode,
  hash,
  sanitize,
  selectCases,
} from "./studio-image-evals-data.mjs";
import { useLocalEvalEnvironment } from "./studio-image-evals-env.mjs";
import {
  installMeter,
  ledger,
  priceTables,
} from "./studio-image-evals-meter.mjs";
import { exactText, ocr } from "./studio-image-evals-report.mjs";

const { values } = parseArgs({
  options: {
    models: {
      type: "string",
      default:
        "gemini-pro@1K,gemini-pro@2K,muse-image@1K,seedream-5-pro@1K,nano-banana-2-1@1K",
    },
    out: { type: "string" },
    case: { type: "string" },
    "budget-usd": { type: "string", default: "5" },
  },
});
const cap = Number(values["budget-usd"]);
const dbUrl = URL.parse(process.env.DATABASE_URL ?? "");
if (
  !values.out ||
  !Number.isFinite(cap) ||
  cap <= 0 ||
  process.env.VERCEL ||
  process.env.NODE_ENV === "production" ||
  dbUrl?.hostname !== "127.0.0.1" ||
  dbUrl.port !== "55439" ||
  !["postgres:", "postgresql:"].includes(dbUrl.protocol)
) {
  throw Error(
    "Supply a fresh --out directory, positive budget and loopback PGlite on port 55439.",
  );
}
if (
  !process.env.FAL_KEY?.trim() ||
  !gatewayAuthMode(
    process.env.AI_GATEWAY_API_KEY,
    process.env.VERCEL_OIDC_TOKEN,
  )
) {
  throw Error(
    "Set a fal credential and a Gateway API key or OIDC token before starting.",
  );
}
const out = resolve(values.out);
await mkdir(out, { mode: 0o700 });
process.env.DATABASE_URL_UNPOOLED = process.env.DATABASE_URL;
await useLocalEvalEnvironment(out);
const { imageModel } = await import("@/lib/image-studio/catalog");
const {
  buildFalInput,
  downloadMedia,
  falModelForKind,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} = await import("@/lib/image-studio/fal-client");
async function waitForImage(job: { model: string; requestId: string }) {
  const deadline = Date.now() + 600_000;
  do {
    const status = await fetchQueueStatus(job);
    if (status.kind === "error") throw Error(String(sanitize(status.message)));
    if (status.kind === "completed") {
      const result = await fetchQueueResult(job);
      if (result.kind === "media" && result.media[0]) return result.media[0];
      if (result.kind === "error")
        throw Error(String(sanitize(result.message)));
    }
    await sleep(1500);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + job.model);
}

const { judgeAdImage, AD_EVAL_RUBRIC_VERSION } = await import(
  "@/lib/image-studio/ad-eval-judge"
);
const { judgePreview, judgeReferenceSheet } = await import(
  "@/lib/image-studio/judge-preview"
);
const arms = values.models.split(",").map((label) => {
  const match = /^([a-z0-9-]+)@(0\.5K|1K|2K)$/.exec(label);
  if (!match) throw Error("Use model-id@resolution for each arm.");
  const model = imageModel(match[1]);
  return { model, resolution: match[2], label };
});
if (new Set(arms.map((a) => a.label)).size !== arms.length)
  throw Error("Duplicate model tier");
const comparisonPrompts: Record<string, string> = {
  "brand-01-vela":
    "Make a square product hero for Vela Botanics. Use the reference Vela Serum bottle. Keep its silhouette, dropper and label mark. Warm ivory tabletop, terracotta shadow, generous negative space. Print exactly one line “Quiet Ritual” in luxury serif type. No other words.",
  "brand-02-night-ferry":
    "Create a 4:5 portrait ad. Use the reference Dawn Can, retain the orange band and cream slash. Condensation and hard studio side-light, editorial display type. Exact two-line copy in order: “Cold Brew.” then “Wide Awake!”. No other words.",
  "brand-07-night-ferry-edit":
    "Edit the first reference (the parent). Replace the Dawn Can with the Dusk Can in the second reference and warm the lighting. Preserve the framing, aspect ratio, headline, line breaks and background arrangement. Produce one revised image.",
};
const { cases, brand: defaultBrand } = await casesFile();
const matrix = selectCases(
  cases,
  "all",
  "studio-chat",
  values.case ?? Object.keys(comparisonPrompts).join(","),
).map((brief) => {
  const prompt = comparisonPrompts[brief.id] ?? brief.prompt;
  const kind: "EDIT" | "GENERATE" = brief.references.length
    ? "EDIT"
    : "GENERATE";
  for (const { model, resolution } of arms)
    buildFalInput(
      {
        prompt,
        aspectRatio: brief.expected.aspectRatio,
        resolution,
        outputFormat: "png",
        seed: null,
        imageUrls: brief.references.map(() => "reference"),
      },
      falModelForKind(kind, model.id),
    );
  return { brief, prompt, kind, brand: brief.brand ?? defaultBrand };
});
const path = join(out, "meter.sqlite");
await priceTables(
  path,
  arms.map((a) => a.model.id),
);
const db = ledger(path);
const restore = installMeter(path, cap);
const { createGateway } = await import("ai");
globalThis.AI_SDK_DEFAULT_PROVIDER = createGateway({ fetch: globalThis.fetch });
try {
  for (const { brief, prompt, kind, brand } of matrix) {
    const refs = await Promise.all(
      brief.references.map(async (ref) => {
        const file =
          ref.role === "parent"
            ? join(out, ref.caseId + "-" + arms[0].label + ".png")
            : join(fixtures, ref.file);
        const bytes = await readFile(file);
        return { role: ref.role, bytes, sha256: hash(bytes) };
      }),
    );
    const imageUrls = [];
    for (const [i, ref] of refs.entries())
      imageUrls.push(
        await uploadReference({
          bytes: ref.bytes,
          contentType: "image/png",
          fileName: brief.id + "-" + i + ".png",
        }),
      );
    const referenceImage = await judgeReferenceSheet(refs.map((r) => r.bytes));
    for (const { label, model, resolution } of arms) {
      const id = brief.id + "-" + label;
      const file = join(out, id + ".png");
      db.exec("DELETE FROM active");
      db.prepare("INSERT INTO active VALUES (?)").run(id);
      const endpoint = falModelForKind(kind, model.id);
      const input = buildFalInput(
        {
          prompt,
          aspectRatio: brief.expected.aspectRatio,
          resolution,
          outputFormat: "png",
          seed: null,
          imageUrls,
        },
        endpoint,
      );
      const start = Date.now();
      const submitted = await submitToQueue({
        model: endpoint,
        input,
        webhookUrl: null,
      });
      if (submitted.kind !== "queued")
        throw Error(
          id + " " + submitted.kind + " " + sanitize(submitted.message),
        );
      const job = { model: endpoint, requestId: submitted.requestId };
      const media = await waitForImage(job);
      const image = await downloadMedia(media.url, 40 * 1024 * 1024);
      const latencyMs = Date.now() - start;
      const pixels = sharp(image.bytes);
      const { width, height } = await pixels.metadata();
      await pixels.png().toFile(file);
      const reservation = db
        .prepare(
          "SELECT micros,payload FROM request WHERE caseId=? AND model=?",
        )
        .get(id, endpoint);
      if (!reservation) throw Error("Missing image reservation for " + id);
      const submittedHashes = JSON.parse(
        String(reservation.payload),
      ).references.map((ref: { sha256?: string }) => ref.sha256);
      if (
        JSON.stringify(submittedHashes) !==
        JSON.stringify(refs.map((ref) => ref.sha256))
      ) {
        throw Error("Provider reference bytes or order changed for " + id);
      }
      const imageUsd = Number(reservation.micros) / 1e6;
      const lines = await ocr(file);
      const judgment = await judgeAdImage({
        image: await judgePreview(file),
        referenceImage,
        referencePanels: refs.length ? refs.map((r) => r.role) : undefined,
        finalPrompt: prompt,
        brandLook: brand,
        approvedLines: brief.expected.lines,
        conciseReasons: true,
      });
      const row = {
        brief: brief.id,
        model: model.id,
        resolution,
        aspectRatio: brief.expected.aspectRatio,
        prompt,
        references: refs.map(({ role, sha256 }) => ({ role, sha256 })),
        width,
        height,
        latencyMs,
        lines,
        exactCopy: exactText(
          brief.expected.lines,
          lines,
          brief.expected.noText,
          brief.expected.allowedText,
        ),
        imageUsd,
        judgeModel: judgment.judgeModel,
        rubricVersion: AD_EVAL_RUBRIC_VERSION,
        judgeLatencyMs: judgment.latencyMs,
        judgeUsd:
          judgment.costUsdMicros === null
            ? null
            : Number(judgment.costUsdMicros) / 1e6,
        verdict: judgment.judge,
        qualityPerDollar: judgment.judge.overall / imageUsd,
      };
      await writeFile(join(out, id + ".json"), JSON.stringify(row, null, 2));
      console.log(id, width, height, judgment.judge.overall, imageUsd);
    }
  }
} finally {
  console.log(
    "Total USD including unsettled reservations",
    Number(
      db.prepare("SELECT SUM(micros) AS spend FROM request").get()?.spend,
    ) / 1e6,
  );
  restore();
  db.close();
}
