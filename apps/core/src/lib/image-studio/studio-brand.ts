import { Prisma } from "@sokosumi/database";
import {
  designMdBrandLook,
  designMdPalette,
  distinctColors,
  isDesignMdBlobUrl,
  isNeutral,
  isOwnedProjectLogoUrl,
  normalizeHex,
} from "@sokosumi/utils";
import { DomUtils, parseDocument } from "htmlparser2";
import pTimeout, { TimeoutError } from "p-timeout";

import { badGateway, conflict, unprocessableEntity } from "@/helpers/error";
import { readBrandVisual } from "@/lib/brand-visual";
import prisma from "@/lib/db/prisma";
import { readDesignMdContent } from "@/lib/design-md-blob";
import { recordCoreWarning } from "@/lib/evlog";
import { importStudioProducts } from "@/lib/image-studio/product-import";
import { suggestWebsiteBrandProfile } from "@/lib/image-studio/website-brand-profile";
import { parseOpenGraphFields } from "@/lib/open-graph-html";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { resolveStudioWebsiteLogo } from "@/lib/site-icon";
import { readHomepage } from "@/lib/site-platform";
import {
  type SaveStudioBrandLook,
  studioBrandAssetsSchema,
  studioBrandKitSchema,
  studioBrandLookSchema,
  studioBrandLookStateSchema,
  studioWebsiteCopySchema,
  studioWebsiteDraftSchema,
} from "@/schemas/studio-brand-kit.schema";
import { studioProductImportSchema } from "@/schemas/studio-product.schema";
import { parseBrandBrain } from "@/services/brand-brain.service";

/** Enough for colours, type, and voice. The stored job prompt stays the brief. */
const BRAND_BLOCK_MAX_CHARS = 1600;

/** Bump when brand wrapping or the job's provider prompt guidance changes. */
export const STUDIO_PROMPT_ASSEMBLY_VERSION = "2026-12-10.1";

export interface StudioBrand {
  designMd: string | null;
  designColors?: string[];
  memory: string | null;
  /** Who the business is and sounds like, from the Project's Brand Brain. */
  brandBrain: string | null;
  approvedLines?: string;
  look?: NonNullable<SaveStudioBrandLook["look"]>;
}

const NO_BRAND: StudioBrand = {
  designMd: null,
  memory: null,
  brandBrain: null,
};

export function isApprovedStudioHeadline(
  text: string,
  brand: unknown,
): boolean {
  return parseBrandBrain(brand)?.voice.examples.includes(text) ?? false;
}

export function requireApprovedStudioHeadline(text: string, brand: unknown) {
  if (!isApprovedStudioHeadline(text, brand)) {
    throw unprocessableEntity("Headline is no longer approved in Brand Kit", {
      kind: "studio_headline_not_approved",
    });
  }
}

/**
 * Prefix the fal prompt with the project's Brand Brain, Design and Memory.
 *
 * The job row still stores the person's brief. A missing or unread brand
 * leaves the brief alone (fail open).
 */
export function applyStudioBrandPrompt(
  prompt: string,
  brand: StudioBrand,
  briefFirst = false,
): string {
  const block = studioBrandPromptBlock(brand, prompt);
  if (briefFirst && block) return `${prompt}\n\n${block}`;
  return block ? `${block}\n\nBrief:\n${prompt}` : prompt;
}

/** The exact brand prefix, without the brief, for snapshot hashing. */
export function studioBrandPromptBlock(brand: StudioBrand, brief = ""): string {
  const design = designMdBrandLook(brand.designMd ?? "");
  const look = brand.look ?? design;
  const approved =
    brand.approvedLines
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean) ?? [];
  const noText =
    /\b(?:no[- ](?:on[- ]image |visible )?(?:text|copy|words|lettering|headline)|wordless|text[- ]?(?:free|less)|without (?:any )?(?:text|copy|words|lettering)|(?:do not|don't|never) (?:add|include|render|print) (?:any )?(?:text|words|copy|lettering))\b/i.test(
      brief,
    );
  const exactCopy =
    /\b(?:(?:print|render|write|reproduce|use) exactly\b|no (?:other|additional|marketing|promotional) (?:text|copy|words)|(?:exact|verbatim) (?:copy|lines?|wording|headline|text)|(?:copy|headline|line \d+|text|caption|cta|tagline)\s*[:=“"]|(?:write|say|read|print|include)\s+[“"])/i.test(
      brief,
    );
  const fields: string[] = [];
  function add(
    label: string,
    value: string | undefined | null,
    budget: number,
  ) {
    if (!value?.trim()) return;
    const clipped = value.trim().slice(0, budget);
    fields.push(
      label +
        ": " +
        (clipped.length < value.trim().length
          ? clipped.replace(/\s+\S*$/, "")
          : clipped),
    );
  }
  add("Palette", [...new Set(look.colors)].join(", "), 100);
  add("Fonts", [...new Set(look.fonts)].join(", "), 160);
  const metadata =
    /[#`{}<>]|https?:|\b(?:palette|colou?rs?|fonts?|typeface|typography|css|component|implementation|tagline|headline|slogan)\b/i;
  function notes(value: string | null, memory: boolean) {
    return value
      ?.split(/\r?\n/)
      .filter(
        (line) =>
          !metadata.test(line) &&
          (!memory ||
            /^(?:audience|photography|imagery|lighting|setting|materials?|visual style):/i.test(
              line.trim(),
            )) &&
          !approved.some((copy) =>
            line.toLowerCase().includes(copy.toLowerCase()),
          ),
      )
      .join(" ");
  }
  if (!noText) add("Brand and audience", notes(brand.brandBrain, false), 360);
  add("Tone", design.tone, 90);
  add("Visual direction", notes(brand.memory, true), 180);
  if (!noText && !exactCopy) {
    const lines: string[] = [];
    for (const line of approved) {
      if ([...lines, line].join("\n").length <= 240) lines.push(line);
    }
    if (lines.length)
      fields.push(
        "Approved ad copy (use where relevant):\n" + lines.join("\n"),
      );
  }
  return fields.length
    ? [
        "Follow this project's brand.",
        noText
          ? "Create an entirely unlettered image. Keep products, packaging, labels, signs and backgrounds blank. Use only shapes, materials, lighting and color to communicate the subject."
          : "Use these as art direction. Print only copy requested by the brief.",
        ...fields,
      ].join("\n\n")
    : "";
}

/** The edit receives only approved copy and the effective Studio look. */
export function buildStudioLetteringPrompt(
  headline: string,
  look: { colors: string[]; fonts: string[] },
  area: string,
): string {
  return [
    `Add only this approved headline to the supplied image: ${JSON.stringify(headline)}. Reproduce the wording exactly.`,
    `Letter it into ${area} as part of the ad artwork. Preserve the product, its packaging and printed labels, the scene, composition, lighting, and all other details. Add no other copy or logos.`,
    ...(look.colors.length
      ? [`Use the brand palette: ${look.colors.join(", ")}.`]
      : []),
    ...(look.fonts.length
      ? [
          `Use the brand font names as typographic direction: ${look.fonts.join(", ")}.`,
        ]
      : []),
  ].join("\n\n");
}

const WEBSITE_LOOK_TIMEOUT_MS = 9_000;
const WEBSITE_LOOK_CACHE_TTL_MS = 5 * 60 * 1_000;
const WEBSITE_LOOK_CACHE_SIZE = 200;

type StudioPromptLook = NonNullable<StudioBrand["look"]>;

const websiteLookCache = new Map<
  string,
  { at: number; look: StudioPromptLook | null }
>();

export function forgetStudioWebsiteLookCache(): void {
  websiteLookCache.clear();
}

export interface LoadStudioBrandOptions {
  /**
   * Fall back to reading the project's website for colors and fonts when
   * neither a saved Studio look nor DESIGN.md provides them.
   *
   * Defaults to `true`. Consumers that do not use visual `look` (such as
   * spoken script writing or styled/lettering jobs that bypass brand prompt
   * wrapping) pass `false` to skip the network fetch.
   */
  includeWebsiteLook?: boolean;
}

export async function loadStudioBrand(
  projectId: string,
  options: LoadStudioBrandOptions = {},
): Promise<StudioBrand> {
  const brand: StudioBrand = { ...NO_BRAND };
  const includeWebsiteLook = options.includeWebsiteLook ?? true;
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        designMdUrl: true,
        websiteUrl: true,
        studioBrandLook: true,
        contextMd: true,
        brandBrain: { select: { body: true } },
      },
    });
    if (!project) return NO_BRAND;
    brand.memory = clipBrandText(project.contextMd);
    const savedLook = studioBrandLookSchema.safeParse(project.studioBrandLook);
    if (savedLook.success) brand.look = studioPromptLook(savedLook.data);
    const brain = parseBrandBrain(project.brandBrain?.body);
    brand.brandBrain = brandBrainText(brain);
    const approvedLines = clipBrandText(brain?.voice.examples.join("\n"));
    if (approvedLines) brand.approvedLines = approvedLines;

    try {
      const rawDesign = await readDesignMdContent(project.designMdUrl);
      const design = rawDesign?.trim();
      const designLook = designMdBrandLook(design ?? "");
      const designColors = design
        ? distinctColors([
            ...designLook.colors,
            ...designMdPalette(design).filter((hex) => !isNeutral(hex)),
          ])
        : [];
      brand.designMd = designPromptExcerpt(design, {
        ...designLook,
        colors: designColors,
      });
      if (designColors.length) brand.designColors = designColors;
      if (
        project.designMdUrl &&
        isDesignMdBlobUrl(project.designMdUrl) &&
        rawDesign === null
      ) {
        recordCoreWarning(
          { operation: "image_studio_brand", project: { id: projectId } },
          {
            message: "Could not read project DESIGN.md for image studio",
            why: "The stored DESIGN.md blob could not be fetched",
            fix: "The generation continues with the rest of the project's brand context.",
          },
        );
      }
      if (!brand.look && design) {
        const look = studioPromptLook({
          colors: designColors,
          fonts: designLook.fonts,
        });
        if (look.colors.length || look.fonts.length) brand.look = look;
      }
    } catch (error) {
      recordCoreWarning(
        { operation: "image_studio_brand", project: { id: projectId } },
        {
          message: "Could not read project DESIGN.md for image studio",
          why: "Reading the project's DESIGN.md threw an error",
          fix: "The generation continues with the rest of the project's brand context.",
          details: { failure: messageSafeErrorFields(error) },
        },
      );
    }

    if (includeWebsiteLook && !brand.look && project.websiteUrl) {
      const look = await readCachedWebsiteLook(projectId, project.websiteUrl);
      if (look) brand.look = look;
    }
  } catch (error) {
    recordCoreWarning(
      { operation: "image_studio_brand", project: { id: projectId } },
      {
        message: "Could not load project brand for image studio",
        why: "Reading the project's brand record failed",
        fix: "The generation continues without the project's brand context.",
        details: { failure: messageSafeErrorFields(error) },
      },
    );
  }
  return brand;
}

async function readCachedWebsiteLook(
  projectId: string,
  websiteUrl: string,
): Promise<StudioPromptLook | null> {
  const cacheKey = JSON.stringify([projectId, websiteUrl]);
  const cached = websiteLookCache.get(cacheKey);
  if (cached && Date.now() - cached.at < WEBSITE_LOOK_CACHE_TTL_MS) {
    return cached.look
      ? { colors: [...cached.look.colors], fonts: [...cached.look.fonts] }
      : null;
  }
  try {
    const visual = await pTimeout(
      readBrandVisual(websiteUrl, {
        includeDeclaredNeutrals: true,
      }),
      {
        milliseconds: WEBSITE_LOOK_TIMEOUT_MS,
        message: "Website visual timed out",
      },
    );
    const look = studioPromptLook(visual);
    const resolved = look.colors.length || look.fonts.length ? look : null;
    if (websiteLookCache.size >= WEBSITE_LOOK_CACHE_SIZE) {
      const oldest = websiteLookCache.keys().next().value;
      if (oldest !== undefined) websiteLookCache.delete(oldest);
    }
    websiteLookCache.set(cacheKey, { at: Date.now(), look: resolved });
    if (!resolved) {
      recordCoreWarning(
        { operation: "image_studio_brand", project: { id: projectId } },
        {
          message:
            "Website visual has no brand colors or fonts for image studio",
          why: "The project website did not expose usable palette colors or font families",
          fix: "Set Brand Kit colors or fonts in Studio to steer image generations.",
        },
      );
    }
    return resolved
      ? { colors: [...resolved.colors], fonts: [...resolved.fonts] }
      : null;
  } catch (error) {
    recordCoreWarning(
      { operation: "image_studio_brand", project: { id: projectId } },
      {
        message: "Could not read website visual for image studio",
        why:
          error instanceof TimeoutError
            ? "Reading the project website visual timed out"
            : "Reading the project website visual failed",
        fix: "The generation continues with the rest of the project's brand context.",
        details: { failure: messageSafeErrorFields(error) },
      },
    );
    return null;
  }
}

function studioPromptLook(look: StudioPromptLook): StudioPromptLook {
  return {
    colors: look.colors
      .slice(0, 8)
      .map((color) => normalizeHex(color) ?? color),
    fonts: look.fonts.filter((font) => font.length <= 80).slice(0, 4),
  };
}

export async function readStudioBrandKit(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      studioBrandAssets: true,
      logo: true,
      studioLogoPosition: true,
      studioBrandLook: true,
      studioBrandLookRevision: true,
      briefing: true,
      designMdUrl: true,
      brandBrain: { select: { body: true, updatedAt: true } },
    },
  });
  const design = await readDesignMdContent(project.designMdUrl);
  const look = designMdBrandLook(design ?? "");
  const customLook = studioBrandLookSchema.safeParse(project.studioBrandLook);
  const brain = parseBrandBrain(project.brandBrain?.body);
  const logo =
    project.logo && isOwnedProjectLogoUrl(project.logo, projectId)
      ? project.logo
      : null;
  return studioBrandKitSchema.parse({
    logo,
    assets: studioBrandAssetsSchema.parse(project.studioBrandAssets ?? []),
    studioLogoPosition: logo ? (project.studioLogoPosition ?? null) : null,
    colors: customLook.data?.colors ?? look.colors,
    fonts: customLook.data?.fonts ?? look.fonts,
    lookRevision: project.studioBrandLookRevision ?? 0,
    hasCustomLook: customLook.success,
    summary: brain?.summary ?? project.briefing?.slice(0, 2000) ?? "",
    tone: brain?.voice.tone ?? look.tone ?? "",
    audience: brain?.audience ?? [],
    approvedLines: brain?.voice.examples ?? [],
    version: project.brandBrain?.updatedAt?.toISOString() ?? null,
  });
}

export async function saveStudioBrandLook(
  projectId: string,
  workspaceId: string,
  { look, lookRevision }: SaveStudioBrandLook,
) {
  const customLook = look && {
    colors: [
      ...new Set(look.colors.map((color) => normalizeHex(color) ?? color)),
    ],
    fonts: [...new Set(look.fonts)],
  };
  const [project] = await prisma.project.updateManyAndReturn({
    where: {
      id: projectId,
      workspaceId,
      studioBrandLookRevision: lookRevision,
    },
    data: {
      studioBrandLook: customLook ?? Prisma.DbNull,
      studioBrandLookRevision: { increment: 1 },
    },
    select: { designMdUrl: true, studioBrandLookRevision: true },
  });
  if (!project)
    throw conflict(
      "The Studio brand look changed. Reopen Brand Kit and try again.",
    );
  const effective =
    customLook ??
    designMdBrandLook((await readDesignMdContent(project.designMdUrl)) ?? "");
  return studioBrandLookStateSchema.parse({
    colors: effective.colors,
    fonts: effective.fonts,
    lookRevision: project.studioBrandLookRevision,
    hasCustomLook: customLook !== null,
  });
}

export async function readStudioWebsiteCopy(projectId: string) {
  return readWebsiteCopy(await studioWebsiteUrl(projectId));
}

export async function prepareStudioWebsiteDraft(
  projectId: string,
  profileWorkspaceId?: string,
) {
  const websiteUrl = await studioWebsiteUrl(projectId);
  const [brandCopy, products, visual] = await Promise.allSettled([
    readWebsiteCopy(websiteUrl, profileWorkspaceId),
    importStudioProducts(websiteUrl, profileWorkspaceId).then((found) =>
      studioProductImportSchema.parse({ products: found }),
    ),
    profileWorkspaceId
      ? prepareStudioWebsiteVisual(websiteUrl, projectId)
      : undefined,
  ]);
  return studioWebsiteDraftSchema.parse({
    brandCopy: brandCopy.status === "fulfilled" ? brandCopy.value : null,
    products: products.status === "fulfilled" ? products.value.products : null,
    ...(profileWorkspaceId
      ? { visual: visual.status === "fulfilled" ? visual.value : null }
      : {}),
  });
}

async function prepareStudioWebsiteVisual(
  websiteUrl: string,
  projectId: string,
) {
  const [look, logo] = await Promise.allSettled([
    readBrandVisual(websiteUrl, { includeDeclaredNeutrals: true }),
    resolveStudioWebsiteLogo(websiteUrl, projectId),
  ]);
  const colors = look.status === "fulfilled" ? look.value.colors : [];
  const fonts =
    look.status === "fulfilled"
      ? look.value.fonts.filter((font) => font.length <= 80)
      : [];
  const candidate = logo.status === "fulfilled" ? logo.value : null;
  return candidate || colors.length || fonts.length
    ? { colors, fonts, logo: candidate }
    : null;
}

async function studioWebsiteUrl(projectId: string) {
  const { websiteUrl } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { websiteUrl: true },
  });
  if (!websiteUrl) throw unprocessableEntity("Set a project website first");
  return websiteUrl;
}

async function readWebsiteCopy(
  websiteUrl: string,
  profileWorkspaceId?: string,
) {
  const page = await readHomepage(websiteUrl);
  const contentType = page?.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (
    !page ||
    (contentType !== "text/html" && contentType !== "application/xhtml+xml")
  ) {
    throw badGateway("Could not read the project website");
  }

  const html = page.html.slice(0, 512 * 1024);
  const document = parseDocument(html);
  const description = DomUtils.getElementsByTagName(
    "meta",
    document.children,
  ).find((tag) => tag.attribs.name?.toLowerCase() === "description")?.attribs
    .content;
  const summary = websiteCopyLine(
    parseOpenGraphFields(html).description ?? description,
  );
  const main = DomUtils.getElementsByTagName("main", document.children)[0];
  const headlines = DomUtils.getElementsByTagName(
    (name) => name === "h1" || name === "h2",
    main?.children ?? document.children,
  );
  const lines = [
    ...new Set(
      headlines
        .map((heading) => websiteCopyLine(DomUtils.textContent(heading)))
        .filter((line): line is string => line !== null && line !== summary),
    ),
  ].slice(0, 4);
  const profile = profileWorkspaceId
    ? await suggestWebsiteBrandProfile(
        profileWorkspaceId,
        [
          summary,
          ...lines,
          ...DomUtils.getElementsByTagName(
            "p",
            main?.children ?? document.children,
            true,
            24,
          ).map((paragraph) =>
            websiteCopyLine(DomUtils.textContent(paragraph)),
          ),
        ]
          .filter(Boolean)
          .join("\n"),
      )
    : {};
  return studioWebsiteCopySchema.parse({ summary, lines, ...profile });
}

function websiteCopyLine(value: string | undefined | null): string | null {
  const text = value?.replace(/\s+/g, " ").trim();
  return text && text.length <= 2_000 ? text : null;
}

/** The Brand Brain lines a picture can follow: its summary, voice, audience and products. */
function brandBrainText(
  brain: ReturnType<typeof parseBrandBrain>,
): string | null {
  if (!brain) return null;
  return clipBrandText(
    [
      brain.summary,
      `Voice: ${brain.voice.tone}`,
      brain.audience.length > 0 ? `Audience: ${brain.audience.join("; ")}` : "",
      brain.products.length > 0 ? `Products: ${brain.products.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function clipBrandText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.length > BRAND_BLOCK_MAX_CHARS
    ? trimmed.slice(0, BRAND_BLOCK_MAX_CHARS)
    : trimmed;
}
function designPromptExcerpt(
  content: string | undefined,
  { colors, fonts }: ReturnType<typeof designMdBrandLook>,
): string | null {
  if (!content || content.length <= BRAND_BLOCK_MAX_CHARS) {
    return content || null;
  }
  return clipBrandText(
    [
      colors.length ? `Brand colors: ${colors.join(", ")}` : "",
      fonts.length ? `Brand fonts: ${fonts.join(", ")}` : "",
      content,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}
