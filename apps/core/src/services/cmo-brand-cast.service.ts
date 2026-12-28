import { generateText } from "ai";
import { z } from "zod";
import { getEnv } from "@/config/env";
import {
  availableStudioHarnessModels,
  generateBudgetedStudioImage,
  generateStudioHarnessImage,
  type StudioHarnessModel,
} from "@/lib/image-studio/studio-harness-bridge";
import { TALKING_VIDEO_VOICE_GENDERS } from "@/lib/image-studio/talking-video";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import {
  CREATIVE_HARNESS_MODEL_ID,
  type CreativeBudgetLedger,
  composeSignal,
  estimateStepHoldUsd,
  gatewayRefusedRequest,
} from "@/services/cmo-creative-harness.service";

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
  "Every character is a young adult, clearly over 21 and no older than their early thirties, and attractive in a natural, friendly, well-groomed way: someone a viewer likes looking at and trusts. Never sexualised: everyday clothes, no suggestive pose, framing or expression. Say the age and this look in `portraitPrompt`.",
  "Ensure genuine variety across the 3-4 characters: mix genders, looks and backgrounds, everyday real-world settings (sunlit apartment desk, neighborhood coffee shop, creative studio, city walk), and delivery styles (candid founder-peer, sharp pragmatic explainer, dry-humored insider, hands-on builder).",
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
  generatePose?: typeof generateStudioHarnessImage;
}): Promise<BrandCastPoseAsset[]> {
  const requested = input.poses ?? ["candid", "full_body"];
  const generateImg = input.generatePose ?? generateStudioHarnessImage;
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

    const edited = await generateImg({
      model: "nano-banana-2-1",
      prompt,
      aspectRatio: "9:16",
      referenceImages: [
        { bytes: input.heroPortraitPng, fileName: "character-hero.png" },
      ],
    });
    results.push({
      pose,
      png: edited.png,
      model: BRAND_CAST_POSE_EDIT_ENDPOINT,
      costUsd: edited.costUsd ?? POSE_EDIT_COST_USD,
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
  ledger?: CreativeBudgetLedger;
  signal?: AbortSignal;
}): Promise<BrandCastResult> {
  const count = input.count ?? 4;
  const includeExtraPoses = input.includeExtraPoses ?? true;
  const portraitModel =
    input.portraitModel ??
    (input.generatePortrait ||
    availableStudioHarnessModels("9:16").includes("flux-3-1-image")
      ? "flux-3-1-image"
      : "nano-banana-2-1");
  const generate = input.generatePortrait ?? generateStudioHarnessImage;
  const generateImg: typeof generateStudioHarnessImage = (request) =>
    input.ledger
      ? generateBudgetedStudioImage(input.ledger, 0, generate, {
          ...request,
          abortSignal: input.signal,
        })
      : generate(request);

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

  const prompt = [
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
    .join("\n");
  const maxOutputTokens = 5_000;
  input.signal?.throwIfAborted();
  const hold = input.ledger?.reserve(
    0,
    "ugc/cast-planner",
    estimateStepHoldUsd(
      Buffer.byteLength(CAST_PLANNER_SYSTEM + prompt),
      0,
      maxOutputTokens,
    ),
  );
  const started = performance.now();
  const planned = await generateText({
    ...request,
    telemetry: { functionId: "cmo-brand-cast-planner" },
    providerOptions: reasoningOptions(
      CREATIVE_HARNESS_MODEL_ID,
      "low",
      request.providerOptions,
    ),
    system: CAST_PLANNER_SYSTEM,
    prompt,
    maxRetries: 0,
    maxOutputTokens,
    abortSignal: composeSignal(60_000, input.signal),
  }).catch((error: unknown) => {
    if (hold) {
      input.ledger?.settle(
        hold,
        gatewayRefusedRequest(error) ? { gateway: { cost: 0 } } : undefined,
        undefined,
        Math.round(performance.now() - started),
      );
    }
    throw error;
  });
  if (hold) {
    input.ledger?.settle(
      hold,
      planned.providerMetadata,
      planned.usage,
      Math.round(performance.now() - started),
    );
  }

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
      "Authentic handheld vertical 9:16 smartphone front-camera portrait, chest-up, centered eye-level gaze directly into the camera lens, relaxed mouth slightly closed ready to speak, natural skin texture, natural daylight, realistic candid UGC creator aesthetic. A young adult in their twenties or early thirties, naturally attractive and friendly, in everyday clothes.",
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
    if (includeExtraPoses && (getEnv().FAL_KEY || input.generatePortrait)) {
      const extra = await generateAdditionalCharacterPoses({
        character: plan,
        heroPortraitPng: generated.png,
        generatePose: generateImg,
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
