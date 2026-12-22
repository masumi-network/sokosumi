import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { generateText, Output } from "ai";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { installEvalOutboundGuard } from "@/lib/evals/outbound-guard";
import { runFfmpeg } from "@/lib/ffmpeg";
import {
  CREATIVE_CSP,
  type CreativeRenderer,
  validateCreativeHtml,
} from "@/lib/image-studio/creative-harness-renderer";
import { shortVideoReviewVerdictSchema } from "@/lib/image-studio/short-video-video-review";
import {
  localChatGptPlanModel,
  planRealJevEnabled,
} from "@/lib/local-chatgpt-plan";
import { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { runShortVideoPieceHarness } from "@/services/cmo-short-video-harness.service";
import { storySchema } from "./adapt";
import { chooseReferences } from "./choose";
import { directReference } from "./direct";
import { loadReferenceMaterial } from "./material";
import { aspectRatioOf, probeVideo } from "./probe";
import { rankReferences } from "./selection";

const download = vi.hoisted(() => vi.fn());
vi.mock("./source", async (original) => ({
  ...(await original<typeof import("./source")>()),
  downloadReferenceVideo: download,
}));

const planTest = it.runIf(
  process.env.CMO_REFERENCE_PLAN_DIR &&
    process.env.SOKO_BOT_LOCAL_CHATGPT_PLAN === "1",
);

planTest(
  "chooses a visual premise over a keyword match and rejects a lone unsupported demo",
  async () => {
    expect(planRealJevEnabled()).toBe(true);
    installEvalOutboundGuard("enforce");
    const input = {
      brief:
        "Produktdemo für den Frühstückstisch, ganz ohne Worte. Wir haben nur Aufnahmen von Keramik mit Obst. Keine App, keine Kundenberichte.",
      brand: "Tonklar, handgemachte Keramik in leuchtenden Farben.",
      presenter: false,
      video: true,
      phone: false,
      recent: [],
      budgetUsd: 2.2,
    };
    const row = (id: string, summary: string, pictures: string[]) => ({
      id,
      enabled: true,
      status: "READY" as const,
      sourceUrl: "https://x.com/fixture/status/" + id,
      aspectRatio: "9:16",
      needsPresenter: false,
      kinds: ["product_demo"],
      durationSec: 11,
      cutTimes: [4, 8],
      card: {
        name: "Morning",
        summary,
        durationSec: 11,
        constants: ["Centred"],
        palette: "Bold",
        typography: "Thin",
        sound: "Silent",
        beats: pictures.map((picture, i) => ({
          kind: "product",
          startSec: 4 * i,
          durationSec: i === 2 ? 3 : 4,
          picture,
          motion: "Tilt",
          text: "",
        })),
      },
      soundCard: {
        summary: "Silent",
        bpm: 0,
        genre: [],
        sections: [{ startSec: 0, endSec: 11, text: "Silent", styles: [] }],
      },
    });
    const ranked = rankReferences(
      [
        row(
          "1",
          "Produktdemo für den Frühstückstisch. A customer proves time saved in an app with their usage history.",
          [
            "Their login screen",
            "Recorded usage analytics",
            "Verified customer results",
          ],
        ),
        row(
          "2",
          "A bold colour moves between breakfast objects, ending on an unexpected stack.",
          [
            "A bright fruit lands",
            "Matching vessel in another colour",
            "The full stack",
          ],
        ),
      ],
      input,
    );
    expect(ranked.map((r) => r.id)).toEqual(["1", "2"]);
    const ledger = new CreativeBudgetLedger(input.budgetUsd);
    const choose = (options: typeof ranked) =>
      chooseReferences(options, input, ledger, AbortSignal.timeout(20000));
    expect((await choose(ranked)).map((r) => r.id)).toEqual(["2"]);
    expect(await choose(ranked.slice(0, 1))).toEqual([]);
  },
  45000,
);

// Deliberately opt-in. The plan sees JPEGs, not audio or native video.
planTest(
  "edits real brand clips and compares them to a different edit on the local plan",
  async () => {
    expect(planRealJevEnabled()).toBe(true);
    installEvalOutboundGuard("enforce");
    vi.stubEnv("FAL_KEY", undefined);
    vi.stubEnv("AI_GATEWAY_API_KEY", undefined);
    const out = resolve(process.env.CMO_REFERENCE_PLAN_DIR!);
    await mkdir(out, { recursive: true });
    const fixture = (key: string) =>
      resolve("../cmo-website/public/town/film-" + key + ".mp4");
    // Optional real source + manually annotated narrative, both local to this run.
    const story =
      process.env.CMO_REFERENCE_PLAN_STORY === "1"
        ? storySchema.parse(
            JSON.parse(await readFile(join(out, "story.json"), "utf8")),
          )
        : null;
    const file = join(out, story ? "source.mp4" : "reference.mp4");
    if (!story)
      await runFfmpeg(
        [
          "-y",
          ...["foldaway", "sidepath", "nudgebox"].flatMap((key) => [
            "-i",
            fixture(key),
          ]),
          "-filter_complex",
          "[0:v]trim=start=0.25:duration=3.25,setpts=PTS-STARTPTS[a];[1:v]trim=start=0.25:duration=3.5,setpts=PTS-STARTPTS[b];[2:v]trim=start=0.25:duration=3.25,setpts=PTS-STARTPTS[c];[a][b][c]concat=n=3:v=1:a=0[v]",
          "-map",
          "[v]",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-threads",
          "2",
          "-preset",
          "veryfast",
          file,
        ],
        { cwd: out, timeoutMs: 90000 },
      );
    const mp4 = await readFile(file);
    download.mockResolvedValue(mp4);
    const { cutTimes, durationSec, width, height } = await probeVideo(
      file,
      out,
    );
    if (!story) expect(cutTimes).toEqual([3.25, 6.75]);
    const beats = story
      ? [0, ...cutTimes].map((startSec, i) => {
          const moment = story.moments.findLast((m) => m.startSec <= startSec)!;
          return {
            kind: moment.role,
            startSec,
            durationSec: Number(
              ((cutTimes[i] ?? durationSec) - startSec).toFixed(2),
            ),
            picture: moment.action,
            motion: "Follow the key gesture",
            text: "",
          };
        })
      : ["hook", "motion", "result"].map((kind, i) => ({
          kind,
          startSec: [0, 3.25, 6.75][i]!,
          durationSec: i === 1 ? 3.5 : 3.25,
          picture: [
            "Bold object surrounded by a quiet margin",
            "Motion across frame",
            "Surprising shape in a contrasting colour",
          ][i]!,
          motion: "Keep the subject centre stage",
          text: "",
        }));
    const card = {
      ...(story ? { story } : {}),
      name: "Morning ritual",
      summary: "Change the morning routine",
      durationSec,
      constants: ["Centred product", "Cut on movement"],
      palette: "Bold colour contrast",
      typography: "Concise",
      sound: "Silent",
      beats,
    };
    const sourceUrl = "https://x.com/fixture/status/1";
    const [selected] = rankReferences(
      [
        {
          id: "local",
          enabled: true,
          needsPresenter: false,
          status: "READY",
          aspectRatio: aspectRatioOf(width, height),
          kinds: ["product_demo"],
          sourceUrl,
          card,
          cutTimes,
          durationSec,
          soundCard: {
            summary: "Silent",
            bpm: 0,
            genre: [],
            sections: [
              { startSec: 0, endSec: durationSec, text: "Silent", styles: [] },
            ],
          },
        },
      ],
      {
        brief: "Product demo",
        brand: "Ceramics",
        video: true,
        phone: false,
        presenter: false,
        budgetUsd: 2.2,
        recent: [],
      },
    );
    expect(selected).toBeDefined();
    const material = await loadReferenceMaterial({
      sourceUrl,
      card,
      cutTimes,
      durationSec,
      sampleCutTimes: selected!.sampleCutTimes,
      signal: AbortSignal.timeout(60000),
    });
    const reference = directReference(selected!, material, false);
    if (story)
      expect(reference.adaptation?.sourceDurationSec).toBe(durationSec);
    const browser = await puppeteer.launch({
      executablePath:
        process.env.CHROMIUM_EXECUTABLE_PATH ??
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: true,
      args: ["--disable-background-networking"],
    });
    try {
      const renderer: CreativeRenderer = {
        backend: "sandbox",
        async render(input) {
          validateCreativeHtml(input);
          const page = await browser.newPage();
          try {
            await page.setOfflineMode(true);
            await page.setJavaScriptEnabled(false);
            await page.setViewport({
              width: input.width,
              height: input.height,
            });
            await page.setContent(
              '<meta http-equiv="Content-Security-Policy" content="' +
                CREATIVE_CSP +
                '">' +
                input.html,
            );
            const png = Buffer.from(
              await page.screenshot({ omitBackground: input.transparent }),
            );
            return {
              png,
              hash: "",
              metrics: {
                width: input.width,
                height: input.height,
                images: 0,
                missing: 0,
                issues: [],
                copy: "",
                logoRects: [],
                textSizes: [],
                minMobileFontPx: null,
                visibleText: "",
              },
            };
          } finally {
            await page.close();
          }
        },
        async renderBatch(inputs) {
          return Promise.all(inputs.map((i) => this.render(i)));
        },
      };
      const plan = localChatGptPlanModel("openai/gpt-6.2-sol")!;
      const result = await runShortVideoPieceHarness({
        reference,
        closing: selected!.closing,
        renderer,
        subtitles: false,
        allowBroll: false,
        brand: {
          businessName: "Tonklar",
          contentLanguage: "de",
          colours: ["#14346b", "#ffc500"],
        },
        languageCode: "de",
        channel: "instagram",
        brief:
          "Introduce Tonklar's morning ceramics with a colour contrast. Use only website_video_clip. Film 1 (8s) shows a yellow mug by an orange. Film 2 (8s) is a blue bowl in sunlight. Show the real object from frame one. Never repeat the same excerpt. No generated scenes. For this silent preview keep titles short and legible.",
        verifiedFacts: ["Tonklar makes a yellow mug and blue bowl."],
        videoAssets: {
          "video-1.mp4": await readFile(fixture("light")),
          "video-2.mp4": await readFile(fixture("studio")),
        },
        maxUsd: 2.2,
        reviewCreative: false,
        reviewScript: false,
        async generateStudioImage() {
          throw new Error("No paid images in this lab");
        },
        async reviewFinalVideo(review) {
          expect(review.reference?.mp4).toBe(mp4);
          await writeFile(join(out, "candidate.mp4"), review.mp4);
          await runFfmpeg(
            [
              "-y",
              "-i",
              "candidate.mp4",
              "-vf",
              `fps=1,scale=180:320,tile=5x${Math.ceil(reference.durationSec / 5)}`,
              "-frames:v",
              "1",
              "candidate.jpg",
            ],
            { cwd: out, timeoutMs: 20000 },
          );
          const judged = await generateText({
            model: plan,
            output: Output.object({ schema: shortVideoReviewVerdictSchema }),
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "Compare the reference frames with a contact sheet of a silent edit, one image per second. Judge centred framing, clear product, colour contrast, safe typography, fresh wording, clean transitions, and changes of shot. Different product and words are wanted. Report severe visual defects in the candidate only as p0, minor issues as warn. Do not infer motion or sound beyond the sampled frames.",
                  },
                  ...(await Promise.all(
                    reference.shots.map(async (s) => ({
                      type: "file" as const,
                      mediaType: "image/jpeg",
                      data: await sharp(s.frames[1] ?? s.frames[0]!)
                        .resize(240)
                        .jpeg()
                        .toBuffer(),
                    })),
                  )),
                  { type: "text", text: "Candidate follows." },
                  {
                    type: "file",
                    mediaType: "image/jpeg",
                    data: await readFile(join(out, "candidate.jpg")),
                  },
                ],
              },
            ],
          });
          return { ...judged.output, costUsd: 0, modelId: "local-plan-frames" };
        },
      });
      await writeFile(join(out, "edit.mp4"), result.mp4);
      await writeFile(
        join(out, "edit.json"),
        JSON.stringify(result.manifest, null, 2),
      );
      const actual = await probeVideo("edit.mp4", out);
      for (const cut of reference.cutTimes)
        expect(
          actual.cutTimes.some((time) => Math.abs(time - cut) < 0.08),
        ).toBe(true);
      expect(result.manifest.reference?.cutTimes).toEqual(reference.cutTimes);
      expect(result.manifest.durationSeconds).toBeCloseTo(
        reference.durationSec,
        1,
      );
      expect(result.manifest.beatKinds).toEqual(
        Array(reference.shots.length).fill("website_video_clip"),
      );
    } finally {
      await browser.close();
      vi.unstubAllEnvs();
    }
  },
  480000,
);
