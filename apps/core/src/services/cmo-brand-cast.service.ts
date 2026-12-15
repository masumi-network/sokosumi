import { setTimeout as sleep } from "node:timers/promises";
import { generateText } from "ai";
import sharp from "sharp";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { downloadMedia, uploadReference } from "@/lib/image-studio/fal-client";
import {
  generateStudioHarnessImage,
  type StudioHarnessModel,
} from "@/lib/image-studio/studio-harness-bridge";
import { TALKING_VIDEO_VOICE_GENDERS } from "@/lib/image-studio/talking-video";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import { CREATIVE_HARNESS_MODEL_ID } from "@/services/cmo-creative-harness.service";

const VALID_VOICES = Object.keys(TALKING_VIDEO_VOICE_GENDERS) as [
  keyof typeof TALKING_VIDEO_VOICE_GENDERS,
  ...(keyof typeof TALKING_VIDEO_VOICE_GENDERS)[],
];

export const BRAND_CAST_POSE_KINDS = [
  "talking",
  "candid",
  "full_body",
] as const;
export type BrandCastPoseKind = (typeof BRAND_CAST_POSE_KINDS)[number];

/**
 * Identity-preserving fal edit model used to derive additional consistent poses
 * (`candid` 3/4 reaction and `full_body` lifestyle) from the hero `talking`
 * portrait so the exact same person appears across Reels, stills and B-roll.
 */
export const BRAND_CAST_POSE_EDIT_ENDPOINT = "google/nano-banana-2.1/edit";
const POSE_EDIT_COST_USD = 0.08;

const castCharacterPlanSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{2,32}$/),
  name: z.string().trim().min(2).max(40),
  role: z.string().trim().min(3).max(120),
  gender: z.enum(["female", "male"]),
  voice: z.enum(VALID_VOICES),
  vibe: z.string().trim().min(6).max(400),
  setting: z.string().trim().min(6).max(400),
  wardrobe: z.string().trim().min(4).max(300),
  bestForAngles: z.array(z.string().trim().min(2).max(80)).min(1).max(4),
  portraitPrompt: z.string().trim().min(30).max(1_400),
  candidPosePrompt: z.string().trim().min(20).max(1_400).optional(),
  fullBodyPosePrompt: z.string().trim().min(20).max(1_400).optional(),
});

const castPlanResponseSchema = z.object({
  characters: z.array(castCharacterPlanSchema).min(3).max(4),
});

export type BrandCastCharacterPlan = z.infer<typeof castCharacterPlanSchema>;

export interface BrandCastPoseAsset {
  pose: BrandCastPoseKind;
  png: Buffer;
  model: string;
  costUsd: number;
}

export interface BrandCastCharacter extends BrandCastCharacterPlan {
  /** Primary 9:16 chest-up talking portrait PNG (anchor for HeyGen lip-sync). */
  portraitPng: Buffer;
  portraitModel: StudioHarnessModel;
  portraitCostUsd: number;
  /** All generated consistent poses for this character (talking, candid, full_body). */
  poses: BrandCastPoseAsset[];
}

export interface BrandCastResult {
  characters: BrandCastCharacter[];
  totalCostUsd: number;
}

const CAST_PLANNER_SYSTEM = [
  "You cast a persistent, reusable team of 3 to 4 always-on UGC video characters for ONE brand.",
  "Every character must feel like a real, relatable human creator from the brand's actual world (never a glossy stock model, never a real celebrity, never a real named founder from the website).",
  "Ensure genuine variety across the 3-4 characters: mix genders, ages (20s to 40s), everyday real-world settings (sunlit apartment desk, neighborhood coffee shop, creative studio, city walk), and delivery styles (candid founder-peer, sharp pragmatic explainer, dry-humored insider, hands-on builder).",
  "Match each character's `voice` strictly to their `gender` from the allowed voice list.",
  "For `portraitPrompt`, describe a single authentic handheld 9:16 vertical smartphone selfie/talking-head frame: eye-level, chest-up, looking straight into the lens with a natural relaxed expression, soft natural window or outdoor daylight, slight authentic iPhone lens feel (NOT overly glossy studio beauty lighting), clean uncluttered background with generous breathing room above the head for UGC captions, and ZERO text, logos, watermarks, microphones-with-logos or screens with writing.",
  "For `candidPosePrompt`, describe the SAME person in the SAME wardrobe and environment from a relaxed 3/4 waist-up candid angle mid-gesture or holding coffee/notebook, looking naturally slightly off-camera or back to lens.",
  "For `fullBodyPosePrompt`, describe the SAME person head-to-toe in a full-body 9:16 candid lifestyle shot standing or walking in their real environment, natural daylight, authentic smartphone framing, zero text/logos/watermarks.",
  "Return strict JSON matching the schema and nothing else.",
].join("\n");

function matchVoiceToGender(
  voice: keyof typeof TALKING_VIDEO_VOICE_GENDERS,
  gender: "female" | "male",
): keyof typeof TALKING_VIDEO_VOICE_GENDERS {
  const actual = TALKING_VIDEO_VOICE_GENDERS[voice];
  if (actual === gender || actual === "neutral") return voice;
  const fallback = VALID_VOICES.find(
    (v) => TALKING_VIDEO_VOICE_GENDERS[v] === gender,
  );
  return fallback ?? voice;
}

async function generateIdentityLockedPoseViaFal(input: {
  heroImageUrl: string;
  prompt: string;
  endpoint?: string;
}): Promise<Buffer> {
  const key = getEnv().FAL_KEY;
  if (!key) {
    throw new Error("FAL_KEY is required for identity-locked character poses.");
  }
  const endpoint = input.endpoint ?? BRAND_CAST_POSE_EDIT_ENDPOINT;
  const subRes = await fetch(`https://queue.fal.run/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Key ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt: input.prompt,
      image_urls: [input.heroImageUrl],
      aspect_ratio: "9:16",
      resolution: "1K",
      output_format: "png",
      num_images: 1,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!subRes.ok) {
    throw new Error(
      `Pose edit submit failed (${subRes.status}): ${(await subRes.text()).slice(0, 240)}`,
    );
  }
  const queued = (await subRes.json()) as {
    status_url: string;
    response_url: string;
  };
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await sleep(2_000);
    const stRes = await fetch(queued.status_url, {
      headers: { Authorization: `Key ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!stRes.ok) continue;
    const st = (await stRes.json()) as { status?: string; error?: string };
    if (st.status === "COMPLETED") {
      const outRes = await fetch(queued.response_url, {
        headers: { Authorization: `Key ${key}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!outRes.ok) {
        throw new Error(`Pose edit result fetch failed (${outRes.status})`);
      }
      const data = (await outRes.json()) as {
        images?: Array<{ url?: string }>;
        image?: { url?: string };
      };
      const url = data.images?.[0]?.url ?? data.image?.url;
      if (!url) throw new Error("Pose edit returned no image URL.");
      const { bytes } = await downloadMedia(url, 25_000_000, "image/png");
      return await sharp(bytes).png().toBuffer();
    }
    if (st.status === "FAILED") {
      throw new Error(`Pose edit failed: ${st.error ?? "unknown"}`);
    }
  }
  throw new Error("Pose edit timed out.");
}

/**
 * Generates identity-locked additional poses (`candid` and `full_body`) from an
 * existing saved hero `talking` portrait PNG so existing Brand Cast characters
 * can be upgraded to multi-pose without regenerating their face.
 */
export async function generateAdditionalCharacterPoses(input: {
  character: Pick<
    BrandCastCharacterPlan,
    "name" | "wardrobe" | "setting" | "candidPosePrompt" | "fullBodyPosePrompt"
  >;
  heroPortraitPng: Buffer;
  poses?: readonly ("candid" | "full_body")[];
}): Promise<BrandCastPoseAsset[]> {
  const requested = input.poses ?? ["candid", "full_body"];
  const heroImageUrl = await uploadReference({
    bytes: input.heroPortraitPng,
    contentType: "image/png",
    fileName: "character-hero.png",
  });
  const results: BrandCastPoseAsset[] = [];

  for (const pose of requested) {
    const prompt =
      pose === "candid"
        ? [
            `Keep the exact same person (identical face, skin texture, hair, age and identity) and identical wardrobe (${input.character.wardrobe}) from the reference image.`,
            input.character.candidPosePrompt ||
              `Waist-up 3/4 candid handheld smartphone shot in ${input.character.setting}, mid-conversation with relaxed natural hand gesture, warm natural daylight, authentic candid UGC feel.`,
            "Strictly wordless photograph. No text, letters, logos, captions or watermarks anywhere.",
          ].join(" ")
        : [
            `Keep the exact same person (identical face, hair, age, build and identity) and matching outfit (${input.character.wardrobe}, paired with simple everyday jeans/trousers and clean sneakers) from the reference image.`,
            input.character.fullBodyPosePrompt ||
              `Full-body head-to-toe 9:16 vertical candid lifestyle photograph in ${input.character.setting}, standing or walking naturally in soft daylight, authentic unposed smartphone camera perspective, entire body including shoes visible in frame.`,
            "Strictly wordless photograph. No text, letters, logos, captions or watermarks anywhere.",
          ].join(" ");

    const png = await generateIdentityLockedPoseViaFal({
      heroImageUrl,
      prompt,
    });
    results.push({
      pose,
      png,
      model: BRAND_CAST_POSE_EDIT_ENDPOINT,
      costUsd: POSE_EDIT_COST_USD,
    });
  }

  return results;
}

/**
 * Plans and generates 3 to 4 persistent Brand Cast UGC characters for a brand
 * (multi-pose portraits including talking head, candid 3/4, and full-body +
 * matched ElevenLabs voices + roles), meant to be saved once per brand and
 * reused across UGC Reels, TikToks, Shorts and lifestyle stills.
 */
export async function generateBrandCast(input: {
  businessName: string;
  website: string;
  brandSummary: string;
  audience?: string | null;
  colours?: readonly string[];
  designDirection?: string | null;
  count?: 3 | 4;
  includeExtraPoses?: boolean;
  portraitModel?: StudioHarnessModel;
  generatePortrait?: typeof generateStudioHarnessImage;
}): Promise<BrandCastResult> {
  const count = input.count ?? 4;
  const includeExtraPoses = input.includeExtraPoses ?? true;
  const portraitModel = input.portraitModel ?? "flux-3-1-image";
  const generateImg = input.generatePortrait ?? generateStudioHarnessImage;

  const femaleVoices = VALID_VOICES.filter(
    (v) => TALKING_VIDEO_VOICE_GENDERS[v] === "female",
  );
  const maleVoices = VALID_VOICES.filter(
    (v) => TALKING_VIDEO_VOICE_GENDERS[v] === "male",
  );

  const request = sokoBotModelRequest({
    role: "agent",
    model: CREATIVE_HARNESS_MODEL_ID,
    purpose: "cmo",
  });

  const planned = await generateText({
    ...request,
    providerOptions: reasoningOptions(
      CREATIVE_HARNESS_MODEL_ID,
      "low",
      request.providerOptions,
    ),
    system: CAST_PLANNER_SYSTEM,
    prompt: [
      `Design exactly ${count} persistent UGC characters for ${input.businessName} (${input.website}).`,
      `Brand summary: ${input.brandSummary}`,
      input.audience ? `Target audience: ${input.audience}` : "",
      input.colours?.length
        ? `Brand palette hints: ${input.colours.join(", ")}`
        : "",
      input.designDirection ? `Visual tone: ${input.designDirection}` : "",
      `Allowed female voices: ${femaleVoices.join(", ")}`,
      `Allowed male voices: ${maleVoices.join(", ")}`,
      `JSON schema: ${JSON.stringify(z.toJSONSchema(castPlanResponseSchema))}`,
    ]
      .filter(Boolean)
      .join("\n"),
    maxOutputTokens: 5_000,
  });

  const rawJson = planned.text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const parsed = castPlanResponseSchema.parse(JSON.parse(rawJson));

  const normalizedPlans = parsed.characters.slice(0, count).map((char) => ({
    ...char,
    voice: matchVoiceToGender(char.voice, char.gender),
  }));

  const characters: BrandCastCharacter[] = [];
  let totalCostUsd = 0;

  for (const plan of normalizedPlans) {
    const prompt = [
      plan.portraitPrompt,
      "Authentic handheld vertical 9:16 smartphone front-camera portrait, chest-up, centered eye-level gaze directly into the camera lens, relaxed mouth slightly closed ready to speak, natural skin texture, natural daylight, realistic candid UGC creator aesthetic.",
      "Strictly wordless photograph. No text, letters, numbers, captions, signage, watermarks, logos or screens with text anywhere.",
    ].join(" ");
    const generated = await generateImg({
      model: portraitModel,
      prompt,
      aspectRatio: "9:16",
    });
    totalCostUsd += generated.costUsd;
    const poses: BrandCastPoseAsset[] = [
      {
        pose: "talking",
        png: generated.png,
        model: generated.model,
        costUsd: generated.costUsd,
      },
    ];
    if (includeExtraPoses && getEnv().FAL_KEY) {
      const extra = await generateAdditionalCharacterPoses({
        character: plan,
        heroPortraitPng: generated.png,
      });
      for (const p of extra) {
        totalCostUsd += p.costUsd;
        poses.push(p);
      }
    }
    characters.push({
      ...plan,
      portraitPng: generated.png,
      portraitModel: generated.model,
      portraitCostUsd: generated.costUsd,
      poses,
    });
  }

  return {
    characters,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
  };
}
