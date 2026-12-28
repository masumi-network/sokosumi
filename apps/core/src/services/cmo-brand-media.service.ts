import { createHash } from "node:crypto";
import {
  FileMetadataState,
  FileResourceLifecycle,
  FileSourceKind,
} from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
import { type BrandBrain, brandBrainSchema } from "@sokosumi/soko-bot";
import { head, list } from "@vercel/blob";
import { waitUntil } from "@vercel/functions";
import pTimeout from "p-timeout";
import type { Browser } from "puppeteer-core";
import { z } from "zod";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { driveOwnerOf } from "@/lib/drive-blob";
import { isEvalProjectNow } from "@/lib/evals/eval-lane-lookup";
import { emitCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import { getRedisClient } from "@/lib/redis";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  capturePage,
  DESKTOP,
  MOBILE,
  type PageCapture,
  type SiteImage,
  type SiteSectionKind,
  type SiteVideo,
  withBrowser,
} from "@/lib/site-capture";
import { readRobots, readSitemapPages } from "@/lib/site-pages";
import {
  probeSiteVideo,
  SITE_VIDEO_EXTENSIONS,
  type SiteVideoType,
  sniffSiteVideoType,
  UnusableSiteVideoError,
} from "@/lib/site-video";
import type { CmoBrandMedia } from "@/schemas/cmo.schema";
import type { Cuso } from "@/services/cmo-cuso.service";
import {
  CMO_BRAND_SITE_FOLDER,
  CMO_SITE_INDEX,
  cmoSiteIndexSchema,
} from "@/services/cmo-site-index";
import {
  type CusoDrive,
  cusoDrive,
  saveCusoProjectFile,
} from "@/services/cuso-project-files.service";

/** Where the material lands: the Project's files, in this Drive folder. */
export const CMO_BRAND_MEDIA_FOLDER = "Brand research";

/** Where the brand's logo files live, and what each is called (".png"). */
export const CMO_BRAND_LOGO_FOLDER = `${CMO_BRAND_MEDIA_FOLDER}/Logo`;
export const CMO_BRAND_LOGO_FILES = {
  src: "logo",
  srcDark: "logo-dark",
  mark: "mark",
} as const;

/** Where the brand's pictures live, the site's and the owner's. */
export const CMO_BRAND_PICTURES_FOLDER = `${CMO_BRAND_MEDIA_FOLDER}/Pictures`;

/**
 * What the owner gave Cuso himself (`owner-…` under Pictures and Logo). A
 * capture never writes such a name, so reading the site again neither
 * overwrites nor hides it.
 */
export const CMO_OWNER_FILE_PREFIX = "owner-";
/** The owner's logo files. While there is one, the site's logo files are not used. */
export const CMO_OWNER_LOGO_FILES = {
  src: `${CMO_OWNER_FILE_PREFIX}logo-main-`,
  srcDark: `${CMO_OWNER_FILE_PREFIX}logo-dark-`,
} as const;

/** The owner's files are no sign that the site was captured. */
const NOT_OWNER_FILES = [
  {
    sourceId: {
      contains: `/${CMO_BRAND_PICTURES_FOLDER}/${CMO_OWNER_FILE_PREFIX}`,
    },
  },
  {
    sourceId: {
      contains: `/${CMO_BRAND_LOGO_FOLDER}/${CMO_OWNER_FILE_PREFIX}`,
    },
  },
];

/** Whether a Drive path is a brand picture or logo the owner gave. */
export function isCmoOwnerBrandFile(path: string): boolean {
  return [CMO_BRAND_PICTURES_FOLDER, CMO_BRAND_LOGO_FOLDER].some((folder) =>
    path.startsWith(`${folder}/${CMO_OWNER_FILE_PREFIX}`),
  );
}

/** Screenshot file names (without ".jpg") and how CMO labels them, in order. */
const PAGE_LABELS: Record<string, string> = {
  home: "Home",
  pricing: "Pricing",
  product: "Product",
  customers: "Customers",
  about: "About",
  blog: "Blog",
  docs: "Docs",
};
/** A page's phone screenshot is named after the page: "pricing-mobile". */
const MOBILE_SUFFIX = "-mobile";
/**
 * A page on a phone from the top, several screens tall and at a phone's own
 * pixel density: a vertical video scrolls it full screen like a screen
 * recording. The one-screen phone shot at 390 pixels wide blurred at 1080 and
 * left almost nothing to scroll.
 */
const PHONE_SCROLL_FOLDER = "Phone scrolls";
const PHONE_SCROLL_SCREENS = 3;
const PHONE_SCALE = 3;

/**
 * Whether a shot is one flat colour: an app that draws nothing until someone
 * signs in. A video that scrolls it shows an empty screen.
 */
async function isBlankShot(shot: Buffer): Promise<boolean> {
  const { default: sharp } = await import("sharp");
  return sharp(shot)
    .stats()
    .then((stats) => stats.channels.every((channel) => channel.stdev < 2))
    .catch(() => false);
}

/** What a section is called where Cuso and CMO name it. */
const SECTION_LABELS: Record<SiteSectionKind, string> = {
  hero: "Hero",
  pricing: "Pricing cards",
  testimonials: "Testimonials",
  customers: "Customer logos",
  faq: "Questions and answers",
  product: "Product shot",
  features: "Feature section",
  cta: "Call to action",
  section: "Section",
};
const SECTION_NAME = new RegExp(
  `^(.+?)-(\\d{2})-(${Object.keys(SECTION_LABELS).join("|")})(?:-(.*))?$`,
);

/** The index of a capture, saved beside its files as index.json. */
const INDEX_FILE = "index.json";
const brandIndexSchema = z.object({
  /** Each page read, by its screenshot's file name. */
  pages: z.array(
    z.object({ name: z.string(), url: z.string(), title: z.string() }),
  ),
  /** Each section cut from a page, by its file name under Sections. */
  sections: z.array(
    z.object({ name: z.string(), title: z.string(), pageUrl: z.string() }),
  ),
  /**
   * Each video saved from a page, by its file name under Videos ("01-demo.mp4").
   * Absent in an index written before videos were kept.
   */
  videos: z
    .array(
      z.object({
        name: z.string(),
        title: z.string(),
        pageUrl: z.string(),
        contentType: z.string(),
        durationSec: z.number().nullable(),
        width: z.number().nullable(),
        height: z.number().nullable(),
        hasAudio: z.boolean().nullable(),
      }),
    )
    .optional(),
});
type BrandIndex = z.infer<typeof brandIndexSchema>;
type BrandIndexVideo = NonNullable<BrandIndex["videos"]>[number];

/** A video's stills are named after it: "01-demo-poster", "01-demo-frame2". */
const VIDEO_FOLDER = "Videos";
const VIDEO_POSTER_SUFFIX = "-poster";
const VIDEO_FRAME_SUFFIX = "-frame2";
const videoStem = (name: string) => name.replace(/\.[a-z0-9]+$/, "");

interface ResearchFile {
  fileId: string;
  pathname: string;
  contentRevision: number;
  /** "", "Competitors", "Pictures", "Sections", "Full pages", "Phone scrolls", "Videos" or "Logo". */
  folder: string;
  /** The file name without ".jpg" or ".png"; a video keeps its extension. */
  name: string;
  /** What Files calls it: for the owner's picture, its description. */
  displayName: string | null;
}

/** A section file's page, kind and words, read from its name. */
function sectionOf(
  file: ResearchFile,
): { page: string; kind: SiteSectionKind; words: string } | null {
  const match =
    file.folder === "Sections" ? file.name.match(SECTION_NAME) : null;
  return match
    ? {
        page: match[1] as string,
        kind: match[3] as SiteSectionKind,
        words: (match[4] ?? "").replace(/-/g, " "),
      }
    : null;
}

/**
 * The brand research saved as the Project's files, newest first: what a
 * member confirmed on the Project (capture confirms each file it saves).
 */
async function listResearchFiles(
  projectId: string,
  /** Only files at this path under the folder ("Site/pages.json"). */
  within = "",
): Promise<ResearchFile[]> {
  const marker = `/${CMO_BRAND_MEDIA_FOLDER}/`;
  const links = await prisma.fileProjectLink.findMany({
    where: {
      projectId,
      state: FileMetadataState.CONFIRMED,
      resource: {
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        lifecycle: FileResourceLifecycle.ACTIVE,
        sourceId: { contains: `${marker}${within}` },
      },
    },
    select: {
      resource: {
        select: {
          id: true,
          sourceId: true,
          contentRevision: true,
          displayName: true,
        },
      },
    },
    orderBy: { resource: { updatedAt: "desc" } },
  });
  const seen = new Set<string>();
  return links.flatMap(({ resource }) => {
    if (seen.has(resource.id)) return [];
    // Only the top-level folder: one of that name deeper down, say inside a
    // data room, is not Cuso's.
    if (
      !driveOwnerOf(resource.sourceId)?.path.startsWith(
        `${CMO_BRAND_MEDIA_FOLDER}/`,
      )
    )
      return [];
    seen.add(resource.id);
    const path = resource.sourceId.slice(
      resource.sourceId.indexOf(marker) + marker.length,
    );
    const slash = path.lastIndexOf("/");
    return [
      {
        fileId: resource.id,
        pathname: resource.sourceId,
        contentRevision: resource.contentRevision,
        folder: slash === -1 ? "" : path.slice(0, slash),
        name: path.slice(slash + 1).replace(/\.(jpg|png)$/, ""),
        displayName: resource.displayName,
      },
    ];
  });
}

/** A site picture's place in the capture ("01-red-sneaker" is "01"). */
function pictureSlot(name: string): string {
  return name.match(/\d+/)?.[0] ?? name;
}

function isOwnerPicture(file: ResearchFile): boolean {
  return file.name.startsWith(CMO_OWNER_FILE_PREFIX);
}

/**
 * The pictures: every one the owner gave, newest first, then the site's, one
 * per slot ("01-red-sneaker"): a later capture whose
 * picture had other alt text saved a second file for the same slot.
 * shortcut: the older file stays in the Project; delete it on recapture if
 * stale pictures confuse members.
 */
function latestPictures(files: ResearchFile[]): ResearchFile[] {
  const slots = new Map<string, ResearchFile>();
  for (const file of files) {
    if (file.folder !== "Pictures" || isOwnerPicture(file)) continue;
    const slot = pictureSlot(file.name);
    if (!slots.has(slot)) slots.set(slot, file);
  }
  return [
    ...files.filter(
      (file) => file.folder === "Pictures" && isOwnerPicture(file),
    ),
    ...[...slots.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, file]) => file),
  ];
}

/**
 * "01-red-sneaker" reads "red sneaker"; "picture-02" had no alt text. The
 * owner's picture is described by its display name, in any script.
 */
function pictureAlt(file: ResearchFile): string {
  if (isOwnerPicture(file))
    return (file.displayName ?? "").replace(/\.jpg$/, "").trim();
  return file.name
    .replace(/^(picture-)?\d+-?/, "")
    .replace(/-/g, " ")
    .trim();
}

/**
 * The site's pictures the owner had taken out, as their alt text is written
 * in a file name: a capture leaves them out. One without alt text cannot be
 * told from its neighbours and may come back.
 */
async function removedPictureWords(projectId: string): Promise<Set<string>> {
  const links = await prisma.fileProjectLink.findMany({
    where: {
      projectId,
      state: FileMetadataState.REJECTED,
      resource: {
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceId: { contains: `/${CMO_BRAND_PICTURES_FOLDER}/` },
      },
    },
    select: { resource: { select: { sourceId: true } } },
  });
  return new Set(
    links.flatMap(({ resource }) => {
      const name = resource.sourceId.split("/").at(-1) ?? "";
      const words = name.match(/^\d+-(.+)\.jpg$/)?.[1];
      return words ? [words] : [];
    }),
  );
}

/** A brand picture as the owner's own changes name it. */
export interface CmoOwnBrandPicture {
  fileId: string;
  description: string;
  fromOwner: boolean;
}

/** The brand pictures an owner can change (no page or section screenshots) and the logo in use. */
export async function listCmoChangeablePictures(projectId: string): Promise<{
  pictures: CmoOwnBrandPicture[];
  logo: { fileId: string; fromOwner: boolean } | null;
  /** The version for dark backgrounds, when it stands beside `logo`. */
  logoOnDark: { fileId: string; fromOwner: boolean } | null;
}> {
  const files = await listResearchFiles(projectId);
  const logos = logoFilesInUse(files);
  const inUse = (file: typeof logos.src) =>
    file ? { fileId: file.fileId, fromOwner: isOwnerPicture(file) } : null;
  return {
    pictures: latestPictures(files).map((file) => ({
      fileId: file.fileId,
      description: pictureAlt(file),
      fromOwner: isOwnerPicture(file),
    })),
    logo: inUse(logos.src ?? logos.srcDark),
    logoOnDark: logos.src ? inUse(logos.srcDark) : null,
  };
}

/**
 * Every file behind one brand picture: an older capture's file for the same
 * slot would show again once the newest is gone. Empty when the file is not
 * one of the Project's brand pictures.
 */
export async function cmoBrandPictureFileIds(
  projectId: string,
  fileId: string,
): Promise<string[]> {
  const pictures = (await listResearchFiles(projectId, "Pictures/")).filter(
    (file) => file.folder === "Pictures",
  );
  const picture = pictures.find((file) => file.fileId === fileId);
  if (!picture) return [];
  if (isOwnerPicture(picture)) return [fileId];
  const slot = pictureSlot(picture.name);
  return pictures
    .filter((file) => !isOwnerPicture(file) && pictureSlot(file.name) === slot)
    .map((file) => file.fileId);
}

/** The owner's logo files on the Project: all, or one version's (`CMO_OWNER_LOGO_FILES`). */
export async function cmoOwnerLogoFileIds(
  projectId: string,
  prefix: string = CMO_OWNER_FILE_PREFIX,
): Promise<string[]> {
  return (await listResearchFiles(projectId, "Logo/"))
    .filter((file) => file.folder === "Logo" && file.name.startsWith(prefix))
    .map((file) => file.fileId);
}

/** Sections Cuso is offered: enough for a month, short enough for his context. */
const MAX_OFFERED_SECTIONS = 16;

/** Sections that show a page at its best: not a plain block or the questions. */
const SHOWN_SECTION_KINDS = new Set<SiteSectionKind>([
  "hero",
  "pricing",
  "testimonials",
  "customers",
  "product",
  "features",
  "cta",
]);

/** A brand picture Cuso can name, and what Core may show in its place. */
export interface CmoBrandPicture {
  fileId: string;
  alt: string;
  /**
   * A screenshot of a whole page, a crop of one of its sections, a photo, or
   * a still of a video the site plays.
   */
  kind?: "page" | "section" | "photo" | "video";
  /** A page screenshot's phone shot, for a tall (9:16) picture or video. */
  phoneFileId?: string;
  /** The same page on a phone, several screens tall, for a video to scroll. */
  phoneScrollFileId?: string;
  /**
   * A page screenshot's desktop first screen and its best sections, for a
   * feed picture: each piece shows another of them.
   */
  wideFileIds?: string[];
  /**
   * A page of the site's documentation (Brand research/Site): Cuso finds it
   * in the site's pages and their notes, not in his list of brand pictures.
   */
  fromSite?: true;
  /** The owner gave this picture himself. */
  fromOwner?: true;
}

const SOFTWARE_BRAND_RE =
  /\b(saas|software|api|sdk|devtools|developer tools?|cloud platform|web app|mobile app|booking platform|booking system|scheduling platform|scheduling app|analytics dashboard|pos app|pos system|\bpos\b|platform|dashboard|crm|erp|blockchain|web3|protocol|open[- ]source|browser extension|ai agent|automation tool|workflow tool|marketplace)\b/i;

const PHYSICAL_OR_LOCAL_BRAND_RE =
  /\b(restaurant|cafe|café|coffee|roaster|roastery|bakery|patisserie|bistro|pizzeria|bar|hotel|venue|buffet|menu|dish|food|kitchen|catering|brewery|winery|salon|barber|spa|dentist|dental|clinic|gym|fitness|boutique|apparel|clothing|workwear|jackets?|shoes|sneakers|fashion|jewelry|furniture|ceramics|flowers|florist|shop|store|retail|whole[- ]bean|handmade|handcrafted|artisan|tailor(?:ing)?|cosmetics|skincare|plumber|electrician|veterinary|pharmacy)\b/i;

/** Strips "for <target buyer>" / "serving <audience>" clauses so what the business sells beats whom it serves. */
const TARGET_AUDIENCE_CLAUSE_RE =
  /\b(?:built\s+for|designed\s+for|made\s+for|tailored\s+(?:to|for)|serving|for)\s+[^.,;!?()]+/gi;

function stripTargetAudience(text: string): string {
  return text.replace(TARGET_AUDIENCE_CLAUSE_RE, " ");
}

/**
 * Whether the brand sells physical products, food, hospitality or local
 * services rather than software, so real product/food/venue photos should lead
 * ahead of website screenshots. Evaluates what the business sells (products,
 * offers) ahead of whom it serves ("workwear for software developers" is
 * non-software; "booking platform for dental clinics" is software).
 */
export function isNonSoftwareBrand(
  brain:
    | Pick<BrandBrain, "summary" | "products" | "offers" | "profile">
    | null
    | undefined,
): boolean {
  if (!brain) return false;
  const offerText = [
    ...(brain.products ?? []),
    ...(brain.offers ?? []).flatMap((offer) => [offer.name, offer.what]),
    brain.profile?.offer?.answer,
  ]
    .filter((text): text is string => Boolean(text))
    .map(stripTargetAudience)
    .join(" ");
  if (offerText.trim()) {
    if (SOFTWARE_BRAND_RE.test(offerText)) return false;
    if (PHYSICAL_OR_LOCAL_BRAND_RE.test(offerText)) return true;
  }
  const summaryText = [brain.summary, brain.profile?.company?.answer]
    .filter((text): text is string => Boolean(text))
    .map(stripTargetAudience)
    .join(" ");
  if (!summaryText.trim()) return false;
  return (
    PHYSICAL_OR_LOCAL_BRAND_RE.test(summaryText) &&
    !SOFTWARE_BRAND_RE.test(summaryText)
  );
}

/** Pages whose photos are usually staff/team headshots rather than product shots. */
const PEOPLE_PAGE_LABEL_RE = /^(about|team|people|leadership|founders?)$/i;

/** URL path or filename tokens that mark team headshots, avatars, or author portraits. */
const PEOPLE_IMAGE_URL_RE =
  /(?:^|[/._-])(team|staff|member|members|founder|founders|co[-_]?founder|ceo|cto|cfo|coo|cmo|author|authors|avatar|avatars|headshot|headshots|portrait|portraits|profile|profiles|speaker|speakers|advisor|advisors|leadership|people|employee|employees|testimonial[-_]?avatar)(?:$|[/._-])/i;

/** Alt text cues that mark team member headshots, executive roles, or avatars. */
const PEOPLE_IMAGE_ALT_RE =
  /\b(team\s+member|headshot|portrait\s+of|avatar|profile\s+(?:photo|picture|pic|image)|co[- ]?founder|founder|ceo|cto|cfo|coo|chief\s+\w+\s+officer|head\s+of|vp\s+of|director\s+of|managing\s+director|advisor|author\s+(?:photo|avatar|image)|our\s+team|the\s+team|staff\s+member)\b/i;

/**
 * Whether a scraped site photo looks like a team headshot, author portrait, or
 * avatar rather than a product or venue shot. Used both at capture time and as
 * a guard when selecting unrequested fallback photos for existing workspaces.
 */
export function isCmoPeopleOrAvatarPicture(input: {
  alt?: string | null;
  url?: string | null;
  pageLabel?: string | null;
}): boolean {
  if (input.pageLabel && PEOPLE_PAGE_LABEL_RE.test(input.pageLabel.trim())) {
    return true;
  }
  if (input.url) {
    let path = input.url;
    try {
      path = new URL(input.url).pathname;
    } catch {
      // Fall back to matching raw string when a relative path is passed.
    }
    if (PEOPLE_IMAGE_URL_RE.test(path)) return true;
  }
  if (input.alt && PEOPLE_IMAGE_ALT_RE.test(input.alt)) return true;
  return false;
}

/**
 * The brand's own pictures from the Project's files, references for images:
 * for software brands, page screenshots and UI sections come first because
 * the interface is the product; for non-software brands (food, retail,
 * hospitality, local services), real product/food/venue photos come first.
 */
export async function listCmoBrandPictures(
  projectId: string,
  options?: { brain?: BrandBrain | null; preferPhotos?: boolean },
): Promise<CmoBrandPicture[]> {
  const files = await listResearchFiles(projectId);
  const preferPhotos =
    options?.preferPhotos ??
    (options?.brain !== undefined
      ? isNonSoftwareBrand(options.brain)
      : await Promise.resolve()
          .then(() =>
            prisma.brandBrain?.findUnique?.({
              where: { projectId },
              select: { body: true },
            }),
          )
          .then((row) => {
            const parsed = brandBrainSchema.safeParse(row?.body);
            return parsed.success ? isNonSoftwareBrand(parsed.data) : false;
          })
          .catch(() => false));
  const sectionFiles = files.flatMap((file) => {
    const section = sectionOf(file);
    return section ? [{ file, ...section }] : [];
  });
  const pageFile = (name: string) =>
    files.find((file) => file.folder === "" && file.name === name);
  const pages = Object.entries(PAGE_LABELS).flatMap(
    ([name, label]): CmoBrandPicture[] => {
      const desktop = pageFile(name);
      const phone = pageFile(`${name}${MOBILE_SUFFIX}`);
      const phoneScroll = files.find(
        (file) => file.folder === PHONE_SCROLL_FOLDER && file.name === name,
      );
      if (!desktop) {
        return phone
          ? [
              {
                fileId: phone.fileId,
                alt: `${label} on a phone page screenshot`,
                kind: "page",
              },
            ]
          : [];
      }
      return [
        {
          fileId: desktop.fileId,
          alt: `${label} page screenshot`,
          kind: "page",
          ...(phone ? { phoneFileId: phone.fileId } : {}),
          ...(phoneScroll ? { phoneScrollFileId: phoneScroll.fileId } : {}),
          wideFileIds: [
            desktop.fileId,
            ...sectionFiles
              .filter(
                (section) =>
                  section.page === name &&
                  SHOWN_SECTION_KINDS.has(section.kind),
              )
              .sort((a, b) => a.file.name.localeCompare(b.file.name))
              .map((section) => section.file.fileId),
          ],
        },
      ];
    },
  );
  const sections = sectionFiles
    .sort(
      (a, b) =>
        Number(a.kind === "section") - Number(b.kind === "section") ||
        a.file.name.localeCompare(b.file.name),
    )
    .slice(0, MAX_OFFERED_SECTIONS)
    .map(({ file, page, kind, words }) => ({
      fileId: file.fileId,
      alt: `${SECTION_LABELS[kind]}, ${PAGE_LABELS[page] ?? page} page${words ? `: ${words}` : ""}`,
      kind: "section" as const,
    }));
  const photos = latestPictures(files).map((file) => ({
    fileId: file.fileId,
    alt: pictureAlt(file),
    kind: "photo" as const,
    ...(isOwnerPicture(file) ? { fromOwner: true as const } : {}),
  }));
  const site = await readCmoResearchJson(
    projectId,
    CMO_SITE_INDEX,
    cmoSiteIndexSchema,
  ).catch(() => null);
  const siteShots = (site?.data.pages ?? []).flatMap(
    (page): CmoBrandPicture[] =>
      page.desktopFileId
        ? [
            {
              fileId: page.desktopFileId,
              alt: `${page.title || page.url} page screenshot`,
              ...(page.phoneFileId ? { phoneFileId: page.phoneFileId } : {}),
              kind: "page",
              wideFileIds: [page.desktopFileId],
              fromSite: true,
            },
          ]
        : page.phoneFileId
          ? [
              {
                fileId: page.phoneFileId,
                alt: `${page.title || page.url} on a phone page screenshot`,
                kind: "page",
                fromSite: true,
              },
            ]
          : [],
  );
  return preferPhotos
    ? [...photos, ...pages, ...sections, ...siteShots]
    : [...pages, ...sections, ...photos, ...siteShots];
}

/**
 * The saved brand pictures a video shows when the website cannot be captured
 * now: what the owner gave first, then real pages, sections and photos from the
 * brand's own site, best first, people's portraits left out. A tall video takes a page's phone shot.
 */
export function videoFallbackPictureIds(
  pictures: readonly CmoBrandPicture[],
  options: { tall: boolean; limit: number },
): string[] {
  return [
    ...pictures.filter((picture) => picture.fromOwner),
    ...pictures.filter(
      (picture) =>
        !picture.fromOwner && !isCmoPeopleOrAvatarPicture({ alt: picture.alt }),
    ),
  ]
    .map((picture) =>
      options.tall ? (picture.phoneFileId ?? picture.fileId) : picture.fileId,
    )
    .slice(0, options.limit);
}

/** A video saved from the brand's site, and the stills cut from it. */
export interface CmoBrandVideo {
  fileId: string;
  /** Its file name under Videos, extension included. */
  name: string;
  title: string;
  pageUrl: string;
  contentType: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  /** A JPEG still of the video; null when none could be made. */
  posterFileId: string | null;
  /** A second still from later in the video. */
  frameFileId: string | null;
}

/** The index's videos joined to their files; one without its file is left out. */
function indexedVideos(
  index: BrandIndex | null,
  files: ResearchFile[],
): {
  entry: BrandIndexVideo;
  file: ResearchFile;
  poster?: ResearchFile;
  frame?: ResearchFile;
}[] {
  const inFolder = (name: string) =>
    files.find((file) => file.folder === VIDEO_FOLDER && file.name === name);
  return (index?.videos ?? []).flatMap((entry) => {
    const file = inFolder(entry.name);
    const stem = videoStem(entry.name);
    return file
      ? [
          {
            entry,
            file,
            poster: inFolder(`${stem}${VIDEO_POSTER_SUFFIX}`),
            frame: inFolder(`${stem}${VIDEO_FRAME_SUFFIX}`),
          },
        ]
      : [];
  });
}

/**
 * The videos the last capture saved from the brand's own pages (product
 * demos, hero loops), each with its stills, in the order the site shows
 * them. Empty before a capture kept any, and when its index cannot be read.
 */
export async function listCmoBrandVideos(
  projectId: string,
): Promise<CmoBrandVideo[]> {
  const index = await readCmoResearchJson(
    projectId,
    INDEX_FILE,
    brandIndexSchema,
  ).catch(() => null);
  if (!index?.data.videos?.length) return [];
  const files = await listResearchFiles(projectId, `${VIDEO_FOLDER}/`);
  return indexedVideos(index.data, files).map(
    ({ entry, file, poster, frame }) => ({
      fileId: file.fileId,
      name: entry.name,
      title: entry.title,
      pageUrl: entry.pageUrl,
      contentType: entry.contentType,
      durationSec: entry.durationSec,
      width: entry.width,
      height: entry.height,
      posterFileId: poster?.fileId ?? null,
      frameFileId: frame?.fileId ?? null,
    }),
  );
}

/**
 * Each video's first still as a brand picture, named by the video's title: a
 * short shows it as it is, like a photo from the site.
 */
export function cmoBrandVideoStills(
  videos: readonly CmoBrandVideo[],
): CmoBrandPicture[] {
  return videos.flatMap((video) =>
    video.posterFileId
      ? [
          {
            fileId: video.posterFileId,
            alt: video.title || "Product video on the site",
            kind: "video" as const,
          },
        ]
      : [],
  );
}

/** The logo file in use for each version: the owner's when he gave one, else the site's. */
function logoFilesInUse(files: ResearchFile[]): {
  src?: ResearchFile;
  srcDark?: ResearchFile;
  mark?: ResearchFile;
} {
  const find = (name: string) =>
    files.find((file) => file.folder === "Logo" && file.name === name);
  const owner = (prefix: string) =>
    files.find(
      (file) => file.folder === "Logo" && file.name.startsWith(prefix),
    );
  const src = owner(CMO_OWNER_LOGO_FILES.src);
  const srcDark = owner(CMO_OWNER_LOGO_FILES.srcDark);
  if (src || srcDark) return { src, srcDark };
  return {
    src: find(CMO_BRAND_LOGO_FILES.src),
    srcDark: find(CMO_BRAND_LOGO_FILES.srcDark),
    mark: find(CMO_BRAND_LOGO_FILES.mark),
  };
}

/** Which logo files the Project has, without downloading them. */
export async function readCmoBrandLogoMetadata(projectId: string): Promise<{
  hasLogo: boolean;
  hasDarkLogo: boolean;
  fileId: string | null;
  darkFileId: string | null;
}> {
  const { src: srcFile, srcDark: darkFile } = logoFilesInUse(
    await listResearchFiles(projectId, "Logo/"),
  );
  const darkFileId = darkFile?.fileId ?? null;
  return {
    hasLogo: Boolean(srcFile ?? darkFile),
    hasDarkLogo: Boolean(darkFile),
    fileId: srcFile?.fileId ?? darkFileId,
    darkFileId,
  };
}

/**
 * The brand's full logo from the Project's files, and its version for a dark
 * background: what goes onto a picture. Null where research saved none.
 */
export async function readCmoBrandLogo(projectId: string): Promise<{
  logo: Uint8Array | null;
  dark: Uint8Array | null;
  /** The logo's Project file, which a styled picture is sent as its second image. */
  fileId: string | null;
  /** The dark-background logo's Project file, when research saved one. */
  darkFileId?: string | null;
}> {
  const { src, srcDark } = logoFilesInUse(await listResearchFiles(projectId));
  const bytes = async (file: ResearchFile | undefined) => {
    if (!file) return null;
    try {
      // Our own Blob store: its bot check refuses the SSRF-safe fetch.
      const response = await fetch((await head(file.pathname)).url, {
        signal: AbortSignal.timeout(15_000),
      });
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    } catch {
      return null;
    }
  };
  const logo = await bytes(src);
  const dark = await bytes(srcDark);
  const darkFileId = dark ? (srcDark?.fileId ?? null) : null;
  return {
    logo,
    dark,
    fileId: logo ? (src?.fileId ?? null) : darkFileId,
    darkFileId,
  };
}

/**
 * A JSON file of the research (by its path under "Brand research"), read
 * from our own Blob store. Null when there is none; throws when there is one
 * that cannot be read, so a caller never takes it for missing and starts over.
 */
export async function readCmoResearchJson<T>(
  projectId: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<{ data: T; updatedAt: Date } | null> {
  const file = (await listResearchFiles(projectId, path)).find(
    (candidate) =>
      `${candidate.folder ? `${candidate.folder}/` : ""}${candidate.name}` ===
      path,
  );
  if (!file) return null;
  const blob = await head(file.pathname);
  const data = await readJsonBlob(blob, schema);
  if (data === null) throw new Error(`Could not read Brand research/${path}`);
  return { data, updatedAt: blob.uploadedAt };
}

const researchTexts = new Map<string, string>();

/**
 * Reads plain-text/markdown files under "Brand research/<within>" matching the
 * requested `fileIds` (already project-scoped via `listResearchFiles`).
 * Cached per uploaded blob revision; fails open per file on network/timeout errors.
 */
export async function readCmoResearchTextsByFileIds(
  projectId: string,
  within: string,
  fileIds: readonly string[],
  timeoutMs = 4_500,
): Promise<Map<string, string>> {
  const wanted = new Set(fileIds.filter(Boolean));
  const out = new Map<string, string>();
  if (wanted.size === 0) return out;

  const files = await listResearchFiles(projectId, within);
  const matched = files.filter((file) => wanted.has(file.fileId));
  if (matched.length === 0) return out;

  await Promise.all(
    matched.map(async (file) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const text = await Promise.race([
          (async (): Promise<string | null> => {
            const blob = await head(file.pathname);
            const key = `${blob.url}?v=${blob.uploadedAt.getTime()}`;
            const cached = researchTexts.get(key);
            if (cached !== undefined) return cached;
            // Our own Blob store: its bot check refuses the SSRF-safe fetch.
            const response = await fetch(key, {
              signal: AbortSignal.timeout(timeoutMs),
            });
            if (!response.ok) return null;
            const body = await response.text();
            if (researchTexts.size >= RESEARCH_BLOB_CACHE_SIZE) {
              const oldest = researchTexts.keys().next().value;
              if (oldest !== undefined) researchTexts.delete(oldest);
            }
            researchTexts.set(key, body);
            return body;
          })(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), timeoutMs);
          }),
        ]);
        if (text !== null) {
          out.set(file.fileId, text);
        }
      } catch {
        // Fail open per blob so one slow head/fetch never blocks other pages.
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }),
  );

  return out;
}

const indexes = new Map<string, BrandIndex | null>();
const siteIndexes = new Map<
  string,
  z.infer<typeof cmoSiteIndexSchema> | null
>();

/** A capture's index.json, read once per upload of it. */
async function readBrandIndex(blob: {
  url: string;
  uploadedAt: Date;
}): Promise<BrandIndex | null> {
  const key = `${blob.url}?v=${blob.uploadedAt.getTime()}`;
  if (indexes.has(key)) return indexes.get(key) ?? null;
  // Our own Blob store: its bot check refuses the SSRF-safe fetch.
  const parsed = await fetch(key, { signal: AbortSignal.timeout(8_000) })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => brandIndexSchema.safeParse(body))
    .catch(() => null);
  if (!parsed) return null;
  const index = parsed.success ? parsed.data : null;
  indexes.set(key, index);
  return index;
}

/** A capture's site index JSON, read once per upload of it. */
async function readCachedSiteIndex(blob: {
  url: string;
  uploadedAt: Date;
}): Promise<z.infer<typeof cmoSiteIndexSchema> | null> {
  const key = `${blob.url}?v=${blob.uploadedAt.getTime()}`;
  if (siteIndexes.has(key)) return siteIndexes.get(key) ?? null;
  const siteIndex = await readJsonBlob(blob, cmoSiteIndexSchema);
  // Leave transient fetch failures uncached so the next read can recover.
  if (siteIndex !== null) {
    if (siteIndexes.size >= RESEARCH_BLOB_CACHE_SIZE) {
      const oldest = siteIndexes.keys().next().value;
      if (oldest !== undefined) siteIndexes.delete(oldest);
    }
    siteIndexes.set(key, siteIndex);
  }
  return siteIndex;
}

type ResearchBlobs = Map<string, { url: string; uploadedAt: Date }>;
const RESEARCH_BLOB_CACHE_MS = 30_000;
const RESEARCH_BLOB_CACHE_SIZE = 200;
const RESEARCH_BLOB_REDIS_TIMEOUT_MS = 50;
const researchBlobSnapshotSchema = z.object({
  expiresAt: z.number(),
  blobs: z.array(
    z.tuple([
      z.string(),
      z.object({ url: z.string(), uploadedAt: z.iso.datetime() }),
    ]),
  ),
});
const researchBlobCache = new Map<
  string,
  {
    revision: string;
    expiry: { expiresAt: number };
    blobs: Promise<ResearchBlobs>;
  }
>();

async function listResearchBlobs(prefix: string): Promise<ResearchBlobs> {
  const blobs: ResearchBlobs = new Map();
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor });
    for (const { pathname, url, uploadedAt } of page.blobs) {
      blobs.set(pathname, { url, uploadedAt });
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return blobs;
}

async function loadResearchBlobs(
  projectId: string,
  prefix: string,
  revision: string,
  entry: { expiresAt: number },
): Promise<ResearchBlobs> {
  const redis = getRedisClient();
  if (!redis) return listResearchBlobs(prefix);

  const hash = createHash("sha256")
    .update(JSON.stringify([getEnv().BLOB_READ_WRITE_TOKEN, revision]))
    .digest("hex");
  const key = `cmo:brand-research:blobs:${projectId}:${hash}`;
  const raw = await pTimeout(redis.get(key), {
    milliseconds: RESEARCH_BLOB_REDIS_TIMEOUT_MS,
  }).catch(() => undefined);
  if (raw) {
    try {
      const snapshot = researchBlobSnapshotSchema.parse(JSON.parse(raw));
      if (snapshot.expiresAt > Date.now()) {
        entry.expiresAt = snapshot.expiresAt;
        return new Map(
          snapshot.blobs.map(([pathname, blob]) => [
            pathname,
            { url: blob.url, uploadedAt: new Date(blob.uploadedAt) },
          ]),
        );
      }
    } catch {
      // Rebuild an unreadable snapshot from Blob.
    }
  }

  const blobs = await listResearchBlobs(prefix);
  const remainingMs = entry.expiresAt - Date.now();
  if (raw !== undefined && remainingMs > 0) {
    waitUntil(
      pTimeout(
        redis.set(
          key,
          JSON.stringify({ expiresAt: entry.expiresAt, blobs: [...blobs] }),
          "PX",
          remainingMs,
          "NX",
        ),
        { milliseconds: RESEARCH_BLOB_REDIS_TIMEOUT_MS },
      ).catch(() => null),
    );
  }
  return blobs;
}

function readResearchBlobs(
  projectId: string,
  prefix: string,
  files: ResearchFile[],
) {
  // Links are read on every request. Rewrites change the revision, and the
  // TTL also picks up changes to blobs that have no confirmed link yet.
  const revision = JSON.stringify(
    files.map(({ fileId, pathname, contentRevision }) => [
      fileId,
      pathname,
      contentRevision,
    ]),
  );
  const now = Date.now();
  const cached = researchBlobCache.get(projectId);
  if (cached?.revision === revision && cached.expiry.expiresAt > now) {
    return cached.blobs;
  }
  const expiry = { expiresAt: now + RESEARCH_BLOB_CACHE_MS };
  const blobs = loadResearchBlobs(projectId, prefix, revision, expiry).catch(
    (error) => {
      if (researchBlobCache.get(projectId)?.blobs === blobs) {
        researchBlobCache.delete(projectId);
      }
      throw error;
    },
  );
  if (researchBlobCache.size >= RESEARCH_BLOB_CACHE_SIZE) {
    const oldest = researchBlobCache.keys().next().value;
    if (oldest !== undefined) researchBlobCache.delete(oldest);
  }
  researchBlobCache.set(projectId, {
    revision,
    expiry,
    blobs,
  });
  return blobs;
}

/**
 * What CMO shows of the research, read from the Project's files: the pages
 * (home first, then home on a phone), each competitor the Brand Brain names
 * and the pictures. Null before research saved anything.
 */
export async function cmoBrandMedia(input: {
  projectId: string;
  websiteUrl: string;
  brain: BrandBrain | null;
}): Promise<CmoBrandMedia | null> {
  const files = await listResearchFiles(input.projectId);
  const first = files[0];
  if (!first) return null;
  const marker = `/${CMO_BRAND_MEDIA_FOLDER}/`;
  const prefix = first.pathname.slice(
    0,
    first.pathname.indexOf(marker) + marker.length,
  );
  const blobs = await readResearchBlobs(input.projectId, prefix, files);
  // A new capture keeps the file name, so the stamp stops browsers and the
  // CDN from showing the one before.
  const shown = (file: ResearchFile) => {
    const blob = blobs.get(file.pathname);
    return blob
      ? {
          url: `${blob.url}?v=${blob.uploadedAt.getTime()}`,
          fileId: file.fileId,
        }
      : null;
  };
  const indexBlob = blobs.get(`${prefix}${INDEX_FILE}`);
  const siteBlob = blobs.get(`${prefix}${CMO_SITE_INDEX}`);
  const [index, siteIndex] = await Promise.all([
    indexBlob ? readBrandIndex(indexBlob) : null,
    siteBlob ? readCachedSiteIndex(siteBlob) : null,
  ]);
  // A capture from before the index names its pages by what research cited.
  const ownPages = input.brain
    ? cmoOwnPages(input.websiteUrl, input.brain)
    : [];
  const pageUrl = (name: string) =>
    index?.pages.find((page) => page.name === name)?.url ??
    ownPages.find((page) => page.label === PAGE_LABELS[name])?.url ??
    new URL("/", input.websiteUrl).href;
  const labels = Object.keys(PAGE_LABELS);
  const order = (file: ResearchFile) =>
    labels.indexOf(file.name.replace(MOBILE_SUFFIX, "")) * 2 +
    Number(file.name.endsWith(MOBILE_SUFFIX));
  const pages = files
    .filter(
      (file) =>
        file.folder === "" && PAGE_LABELS[file.name.replace(MOBILE_SUFFIX, "")],
    )
    .sort((a, b) => order(a) - order(b))
    .flatMap((file) => {
      const saved = shown(file);
      if (!saved) return [];
      const mobile = file.name.endsWith(MOBILE_SUFFIX);
      const name = file.name.replace(MOBILE_SUFFIX, "");
      const full = mobile
        ? undefined
        : files.find(
            (candidate) =>
              candidate.folder === "Full pages" && candidate.name === name,
          );
      return [
        {
          ...saved,
          label: PAGE_LABELS[name] as string,
          pageUrl: pageUrl(name),
          device: mobile ? ("mobile" as const) : ("desktop" as const),
          fullUrl: (full ? shown(full)?.url : null) ?? null,
        },
      ];
    });
  // In the pages' order, each page's sections top to bottom.
  const sections = files
    .flatMap((file) => {
      const section = sectionOf(file);
      return section ? [{ file, section }] : [];
    })
    .sort(
      (a, b) =>
        labels.indexOf(a.section.page) - labels.indexOf(b.section.page) ||
        a.file.name.localeCompare(b.file.name),
    )
    .flatMap(({ file, section }) => {
      const saved = shown(file);
      if (!saved) return [];
      const indexed = index?.sections.find((entry) => entry.name === file.name);
      return [
        {
          ...saved,
          kind: section.kind,
          title: indexed?.title ?? section.words,
          pageLabel: PAGE_LABELS[section.page] ?? section.page,
          pageUrl: indexed?.pageUrl ?? pageUrl(section.page),
        },
      ];
    });
  const competitors = (
    input.brain ? cmoCompetitorPages(input.brain) : []
  ).flatMap((competitor) => {
    const file = files.find(
      (candidate) =>
        candidate.folder === "Competitors" &&
        candidate.name === cmoFileSlug(competitor.name),
    );
    const saved = file ? shown(file) : null;
    return saved
      ? [{ ...saved, name: competitor.name, pageUrl: competitor.url }]
      : [];
  });
  const pictures = latestPictures(files).flatMap((file) => {
    const saved = shown(file);
    return saved ? [{ ...saved, alt: pictureAlt(file) }] : [];
  });
  const videos = indexedVideos(index, files).flatMap(
    ({ entry, file, poster }) => {
      const saved = shown(file);
      return saved
        ? [
            {
              ...saved,
              title: entry.title,
              pageUrl: entry.pageUrl,
              contentType: entry.contentType,
              durationSec: entry.durationSec,
              poster: (poster && shown(poster)) ?? null,
            },
          ]
        : [];
    },
  );
  const logos = logoFilesInUse(files);
  const logoFile = (file: ResearchFile | undefined) =>
    (file && shown(file)) ?? null;
  const siteShot = (name: string) => {
    const file = files.find(
      (candidate) => candidate.folder === "Site" && candidate.name === name,
    );
    return (file && shown(file)) ?? null;
  };
  const stamps = [...blobs.values()].map((blob) => blob.uploadedAt.getTime());
  if (stamps.length === 0) return null;
  return {
    capturedAt: new Date(Math.max(...stamps)).toISOString(),
    pages,
    sections,
    competitors,
    pictures,
    ...(videos.length > 0 ? { videos } : {}),
    logos: {
      logo: logoFile(logos.src),
      dark: logoFile(logos.srcDark),
      mark: logoFile(logos.mark),
    },
    ...(siteIndex && siteIndex.pages.length > 0
      ? {
          site: {
            pages: siteIndex.pages.map((page) => ({
              url: page.url,
              title: page.title,
              summary: page.summary,
              facts: page.facts,
              desktop: siteShot(page.name),
              phone: siteShot(`${page.name}${MOBILE_SUFFIX}`),
            })),
            complete: siteIndex.queue.length === 0,
          },
        }
      : {}),
  };
}

/** A JSON file of the research, read from its blob once per upload. */
const jsonFiles = new Map<string, unknown>();
async function readJsonBlob<T>(
  blob: { url: string; uploadedAt: Date },
  schema: z.ZodType<T>,
): Promise<T | null> {
  const key = `${blob.url}?v=${blob.uploadedAt.getTime()}`;
  // Our own Blob store: its bot check refuses the SSRF-safe fetch.
  const body = jsonFiles.has(key)
    ? jsonFiles.get(key)
    : await fetch(key, { signal: AbortSignal.timeout(8_000) })
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return null;
  if (jsonFiles.size > 200) jsonFiles.clear();
  jsonFiles.set(key, body);
  return parsed.data;
}

/** The homepage and one page of each kind. */
const MAX_OWN_PAGES = 7;
const MAX_COMPETITORS = 8;
const MAX_PICTURES = 12;
const MAX_PICTURE_BYTES = 6_000_000;
/** Pages captured at once in one browser. */
const PARALLEL = 3;

/** Paths worth a screenshot, best first; others (blog, legal, jobs) are not. */
const PAGE_KINDS: { label: string; pattern: RegExp }[] = [
  { label: "Pricing", pattern: /pric|preis|tarif|plans|\/abo(\/|$)/i },
  {
    label: "Product",
    pattern:
      /product|feature|platform|solution|how-it-works|leistung|angebot|menu|speisekarte|shop|collection|store/i,
  },
  { label: "Customers", pattern: /customer|case|stories|kunden|referenz/i },
  { label: "About", pattern: /about|ueber|über|team|company/i },
  { label: "Blog", pattern: /blog|news|journal|magazin|articles|insights/i },
  { label: "Docs", pattern: /docs|documentation|help|guide|support/i },
];

function sameSite(a: URL, b: URL): boolean {
  const host = (url: URL) => url.hostname.replace(/^www\./, "");
  return host(a) === host(b);
}

/**
 * The brand's pages to capture: the homepage, then one pricing, product,
 * customers, about, blog and docs page. A page the research cited comes
 * first, then the one the site links or lists (`found`: its header and
 * footer links, then its sitemap) with the shortest path, which is the
 * section's own page and not a post inside it.
 */
export function cmoOwnPages(
  websiteUrl: string,
  brain: BrandBrain,
  found: string[] = [],
): { label: string; url: string }[] {
  const site = new URL(websiteUrl);
  const onSite = (urls: (string | undefined)[]) =>
    urls
      .map((url) => (url ? URL.parse(url) : null))
      .filter((url): url is URL => url !== null && sameSite(url, site))
      .filter((url) => url.pathname.length > 1);
  const cited = onSite([
    ...brain.offers.map((offer) => offer.url),
    ...Object.values(brain.profile).flatMap(
      (section) => section?.findings.map((finding) => finding.sourceUrl) ?? [],
    ),
  ]);
  const listed = onSite(found).sort(
    (a, b) => a.pathname.length - b.pathname.length,
  );
  // A blog post about pricing is a blog page, wherever "pricing" stands in it.
  const kindOf = (url: URL) =>
    PAGE_KINDS.find((kind) =>
      kind.pattern.test(url.pathname.split("/")[1] ?? ""),
    )?.label;
  const pages = [{ label: "Home", url: new URL("/", site).href }];
  for (const kind of PAGE_KINDS) {
    // Most sites keep prices at /pricing; a page that is not there is skipped.
    const match =
      cited.find((url) => kind.pattern.test(url.pathname)) ??
      listed.find((url) => kindOf(url) === kind.label) ??
      (kind.label === "Pricing" ? new URL("/pricing", site) : undefined);
    if (match && !pages.some((page) => page.url === match.href)) {
      pages.push({
        label: kind.label,
        url: `${match.origin}${match.pathname}`,
      });
    }
    if (pages.length >= MAX_OWN_PAGES) break;
  }
  return pages;
}

/** Competitors with a homepage, as the Brand Brain lists them. */
export function cmoCompetitorPages(
  brain: BrandBrain,
): { name: string; url: string }[] {
  return brain.competitors
    .map((competitor) => {
      const url = competitor.url ? URL.parse(competitor.url) : null;
      return url
        ? { name: competitor.name, url: new URL("/", url).href }
        : null;
    })
    .filter((page): page is { name: string; url: string } => page !== null)
    .slice(0, MAX_COMPETITORS);
}

/** Runs `work` over `items`, `PARALLEL` at a time, keeping their order. */
async function inBatches<T, R>(
  items: T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += PARALLEL) {
    results.push(
      ...(await Promise.all(items.slice(start, start + PARALLEL).map(work))),
    );
  }
  return results;
}

/** The slug of words without a Latin letter or digit. */
const NO_SLUG = "page";

export function cmoFileSlug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || NO_SLUG
  );
}

const PICTURE_DOWNLOAD_TIMEOUT_MS = 15_000;

async function downloadPicture(
  image: SiteImage,
): Promise<{ body: Buffer; contentType: string } | null> {
  try {
    const response = await ssrfSafeFetch(image.url, {
      maxResponseBytes: MAX_PICTURE_BYTES,
      signal: AbortSignal.timeout(PICTURE_DOWNLOAD_TIMEOUT_MS),
    });
    const contentType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim();
    if (!response.ok || !contentType?.startsWith("image/")) return null;
    return { body: Buffer.from(await response.arrayBuffer()), contentType };
  } catch {
    return null;
  }
}

/**
 * The picture as a JPEG, drawn on a white canvas in the capture browser:
 * Instagram posts only JPEGs, and Cuso posts these photos as they are.
 */
async function asJpeg(
  browser: Browser,
  picture: { body: Buffer; contentType: string },
): Promise<Buffer | null> {
  if (picture.contentType === "image/jpeg") return picture.body;
  // A browser that died mid-capture costs this picture, never the capture.
  const page = await browser.newPage().catch(() => null);
  if (!page) return null;
  try {
    const jpeg = await page.evaluate(
      async (source: string) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0);
        return canvas.toDataURL("image/jpeg", 0.92);
      },
      `data:${picture.contentType};base64,${picture.body.toString("base64")}`,
    );
    return jpeg ? Buffer.from(jpeg.split(",")[1] ?? "", "base64") : null;
  } catch {
    return null;
  } finally {
    await page.close().catch(() => undefined);
  }
}

const MAX_SITE_VIDEOS = 8;
/** A response past this is refused before and while it is read, never buffered. */
const MAX_SITE_VIDEO_BYTES = 50 * 1024 * 1024;
const VIDEO_DOWNLOAD_TIMEOUT_MS = 20_000;
/** No video is started after this; the pages and pictures are saved by then. */
const VIDEO_BUDGET_MS = 45_000;
/** What a CDN calls a file it does not know: the bytes decide. */
const UNTYPED = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);

/** Why a video on the site was not kept. */
type VideoRefusal =
  | "unreachable"
  | "status"
  | "content_type"
  | "too_large"
  | "unusable";

/**
 * Downloads one video file through the SSRF-safe fetch, which refuses a
 * response whose Content-Length or streamed body passes the byte cap. Only an
 * MP4, WebM or QuickTime file is kept, and its bytes say which: the type a
 * server declares is never taken for what the file is.
 */
async function downloadSiteVideo(
  video: SiteVideo,
): Promise<{ body: Buffer; contentType: SiteVideoType } | VideoRefusal> {
  try {
    const response = await ssrfSafeFetch(video.url, {
      maxResponseBytes: MAX_SITE_VIDEO_BYTES,
      signal: AbortSignal.timeout(VIDEO_DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) return "status";
    const declared = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (!UNTYPED.has(declared ?? "") && !isSiteVideoType(declared))
      return "content_type";
    const body = Buffer.from(await response.arrayBuffer());
    const sniffed = sniffSiteVideoType(body);
    return sniffed ? { body, contentType: sniffed } : "content_type";
  } catch (error) {
    return error instanceof Error && /maxResponseBytes/.test(error.message)
      ? "too_large"
      : "unreachable";
  }
}

function isSiteVideoType(type: string | undefined): type is SiteVideoType {
  return type !== undefined && Object.hasOwn(SITE_VIDEO_EXTENSIONS, type);
}

/** The video's own poster picture as a JPEG; null when it has none or it fails. */
async function downloadPoster(video: SiteVideo): Promise<Buffer | null> {
  if (!video.posterUrl) return null;
  const picture = await downloadPicture({
    url: video.posterUrl,
    width: 0,
    height: 0,
    alt: "",
  });
  if (!picture) return null;
  const { default: sharp } = await import("sharp");
  return sharp(picture.body)
    .flatten({ background: "#fff" })
    .jpeg({ quality: 88 })
    .toBuffer()
    .catch(() => null);
}

/**
 * Saves the videos the brand's pages play under "Brand research/Videos", one
 * at a time so a single file is in memory: each video, a still of it
 * ("-poster", cut a fifth of the way in, or the page's own poster when ffmpeg
 * is not there) and a second still ("-frame2"). A video that cannot be
 * fetched, is not a video file, is too large or does not decode is left out
 * and counted; it never ends the capture.
 */
async function saveSiteVideos(
  drive: CusoDrive,
  found: SiteVideo[],
  failures: SaveFailure[],
): Promise<{ saved: BrandIndexVideo[]; refused: VideoRefusal[] }> {
  const folder = `${CMO_BRAND_MEDIA_FOLDER}/${VIDEO_FOLDER}`;
  const deadline = Date.now() + VIDEO_BUDGET_MS;
  const saved: BrandIndexVideo[] = [];
  const refused: VideoRefusal[] = [];
  const seen = new Set<string>();
  const videos = found
    .filter((video) => {
      const key = video.url.split(/[?#]/)[0] ?? video.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_SITE_VIDEOS);
  for (const video of videos) {
    if (Date.now() >= deadline) break;
    const download = await downloadSiteVideo(video);
    if (typeof download === "string") {
      refused.push(download);
      continue;
    }
    const extension = SITE_VIDEO_EXTENSIONS[download.contentType];
    const probe = await probeSiteVideo(download.body, extension).catch(
      (error: unknown) =>
        error instanceof UnusableSiteVideoError ? ("unusable" as const) : null,
    );
    if (probe === "unusable") {
      refused.push(probe);
      continue;
    }
    const title = (video.title ?? video.alt ?? "").trim();
    const slot = String(saved.length + 1).padStart(2, "0");
    const stem = title ? `${slot}-${cmoFileSlug(title)}` : `video-${slot}`;
    const name = `${stem}.${extension}`;
    const fileId = await saveCmoResearchFile(
      drive,
      { folder, filename: name },
      download.body,
      download.contentType,
      failures,
    );
    if (!fileId) continue;
    const poster = probe?.poster ?? (await downloadPoster(video));
    for (const [suffix, still] of [
      [VIDEO_POSTER_SUFFIX, poster],
      [VIDEO_FRAME_SUFFIX, probe?.frame ?? null],
    ] as const) {
      if (!still) continue;
      await saveCmoResearchFile(
        drive,
        { folder, filename: `${stem}${suffix}.jpg` },
        still,
        "image/jpeg",
        failures,
      );
    }
    saved.push({
      name,
      title,
      pageUrl: video.pageUrl,
      contentType: download.contentType,
      durationSec: probe?.durationSeconds ?? video.durationSec ?? null,
      width: probe?.width ?? video.width ?? null,
      height: probe?.height ?? video.height ?? null,
      hasAudio: probe?.hasAudio ?? null,
    });
  }
  return { saved, refused };
}

const RECAPTURE_AFTER_MS = 10 * 60_000;
/** No page is started after this; a slow site costs pages, never the run. */
const CAPTURE_BUDGET_MS = 150_000;
/** How far down a page its full-page screenshot reaches. */
const FULL_PAGE_SCREENS = 8;
/** Sections cut from the homepage, and from each other page. */
const HOME_SECTIONS = 10;
const PAGE_SECTIONS = 6;
/** The homepage shots hiring takes first; they never hold up the full capture. */
const HOMEPAGE_FILES = ["home.jpg", "home-mobile.jpg"];
const capturing = new Set<string>();

/** A file a capture could not save, twice: what it was and why. */
export interface SaveFailure {
  folder: string;
  bytes: number;
  failure: ReturnType<typeof messageSafeErrorFields>;
}

/**
 * Saves one file of a capture, trying once more when it fails. A file that
 * cannot be saved is left out and noted in `failures`: it never ends the
 * capture, which is best effort file by file.
 */
export async function saveCmoResearchFile(
  drive: CusoDrive,
  target: { folder: string; filename: string },
  body: Buffer,
  contentType: string,
  failures?: SaveFailure[],
): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await saveCusoProjectFile(drive, target, body, contentType);
    } catch (error) {
      if (attempt < 2) continue;
      failures?.push({
        folder: target.folder,
        bytes: body.byteLength,
        failure: messageSafeErrorFields(error),
      });
      return null;
    }
  }
}

function saveShot(
  drive: CusoDrive,
  folder: string,
  name: string,
  screenshot: Buffer,
  failures?: SaveFailure[],
): Promise<string | null> {
  return saveCmoResearchFile(
    drive,
    { folder, filename: `${cmoFileSlug(name)}.jpg` },
    screenshot,
    "image/jpeg",
    failures,
  );
}

const HOMEPAGE_CAPTURE_TIMEOUT_MS = 120_000;
/** Past its budget, a crawl's page in flight gets this long to finish. */
const CRAWL_GRACE_MS = 15_000;

/**
 * The crawl's whole budget, its wait for the instance's browser included:
 * the browser closes this long after the deadline its loop already checks.
 */
export function crawlSignal(deadline: number): AbortSignal {
  return AbortSignal.timeout(
    Math.max(0, deadline - Date.now()) + CRAWL_GRACE_MS,
  );
}

/**
 * The homepage, on a desktop and on a phone, the moment Cuso is hired: it
 * needs nothing from research, so the Brand Brain opens with it. Each shot is
 * saved as soon as it is taken. Best effort, like the full capture.
 */
export async function captureCmoHomepage(
  cuso: Pick<Cuso, "workspaceId" | "sokoBotId" | "projectId" | "websiteUrl">,
): Promise<void> {
  const drive = await cusoDrive(cuso);
  if (!drive) return;
  const home = new URL("/", cuso.websiteUrl).href;
  if (!(await readRobots(home)).allows("/")) return;
  await withBrowser(
    async (browser: Browser) => {
      await Promise.all([
        capturePage(browser, home).then(
          (capture) =>
            capture &&
            saveShot(drive, CMO_BRAND_MEDIA_FOLDER, "home", capture.screenshot),
        ),
        capturePage(browser, home, MOBILE).then(
          (capture) =>
            capture &&
            saveShot(
              drive,
              CMO_BRAND_MEDIA_FOLDER,
              "home-mobile",
              capture.screenshot,
            ),
        ),
      ]);
      // Bounds the wait for the instance's one browser as well as the shots.
    },
    { signal: AbortSignal.timeout(HOMEPAGE_CAPTURE_TIMEOUT_MS) },
  );
  nudgeFileIndexing();
}

/**
 * Captures in the background once Cuso saves the essentials (competitors
 * named, pages cited). A second essentials save in the same research, or one
 * while a capture runs here, does not start another.
 */
/** A Cuso whose capture read no page is tried again after this long. */
const RETRY_INDEX_AFTER_MS = 6 * 60 * 60_000;

/**
 * Starts the index for one Cuso who has none: hired before the index, or his
 * capture read no page. A Project counts as indexed once it has a page from
 * the top down (`Full pages/`), which only a capture that read a page saves;
 * a Project whose research files changed in the last six hours waits, so a
 * site that never loads is tried four times a day, not every sync. One per
 * call, so the backlog clears a Cuso a sync without crowding the browser.
 */
export async function scheduleMissingCmoBrandIndex(
  cusos: Pick<Cuso, "projectId" | "sokoBotId">[],
  now: Date = new Date(),
): Promise<boolean> {
  if (cusos.length === 0) return false;
  const links = await prisma.fileProjectLink.findMany({
    where: {
      projectId: { in: cusos.map((cuso) => cuso.projectId) },
      OR: [
        {
          resource: {
            sourceId: { contains: `/${CMO_BRAND_MEDIA_FOLDER}/Full pages/` },
          },
        },
        {
          updatedAt: { gte: new Date(now.getTime() - RETRY_INDEX_AFTER_MS) },
          resource: {
            sourceId: { contains: `/${CMO_BRAND_MEDIA_FOLDER}/` },
            NOT: [
              // The site's pages are read on their own rhythm.
              { sourceId: { contains: `/${CMO_BRAND_SITE_FOLDER}/` } },
              ...NOT_OWNER_FILES,
            ],
          },
        },
      ],
    },
    select: { projectId: true },
  });
  const skip = new Set(links.map((link) => link.projectId));
  const next = cusos.find((cuso) => !skip.has(cuso.projectId));
  if (next) scheduleCmoBrandMedia(next.sokoBotId);
  return next !== undefined;
}

export function scheduleCmoBrandMedia(sokoBotId: string): void {
  if (capturing.has(sokoBotId)) return;
  capturing.add(sokoBotId);
  waitUntil(
    runAsBackgroundWork(() =>
      captureCmoBrandMedia(sokoBotId)
        .catch((error) => {
          // After the response, and pages can carry what the brand wrote.
          emitCoreWarning(
            {
              operation: "cmo_brand_media",
              sokoBot: { id: sokoBotId },
              failure: messageSafeErrorFields(error),
            },
            {
              message: "Could not capture the brand's pages for Cuso",
              why: "The brand media capture threw",
              fix: "The Brand Brain opens without these pictures; Cuso's next essentials save captures again. If it repeats, look up the error name and code under failure.",
            },
          );
        })
        .finally(() => capturing.delete(sokoBotId)),
    ),
  );
}

/**
 * Indexes the brand's site, to show research and to make posts from: its
 * homepage and the pricing, product, customers, about, blog and docs pages
 * its header, footer and sitemap lead to (first screen, the page from the
 * top, and on a phone), every page cut into its sections (hero, pricing
 * cards, testimonials, customer logos, product shots, feature grids, the
 * closing call to action), the large pictures on those pages, and each
 * competitor's homepage. Everything is saved as the Project's files under
 * "Brand research", for every member and for later posts, each file as soon
 * as it is taken so CMO shows the first ones while the rest load; index.json
 * beside them names each page read and each section's heading. robots.txt
 * decides what is read, and nothing behind a sign-in is. Best effort: a page
 * that does not load is left out, and none is started once the time budget
 * is spent. Nothing runs when the last capture is minutes old; the homepage
 * shots and the logo hiring took do not count.
 */
export async function captureCmoBrandMedia(sokoBotId: string): Promise<void> {
  // The files are saved as Cuso's runner (ADR 0061). Loaded here: the CMO
  // service imports this module.
  const { findCusoForBot } = await import("@/services/cmo-cuso.service");
  // The workspace, website and Brand Brain are the Project's (ADR 0062).
  const cuso = await findCusoForBot(sokoBotId);
  const brain = brandBrainSchema.safeParse(cuso?.brandBrain);
  if (!cuso || !brain.success) return;
  // An eval lane's Cuso reads its seeded brand files: no headless browser,
  // robots.txt or logo fetch reaches the brand's real site.
  if (await isEvalProjectNow(cuso.projectId)) return;
  const recent = await prisma.fileProjectLink.findFirst({
    where: {
      projectId: cuso.projectId,
      updatedAt: { gte: new Date(Date.now() - RECAPTURE_AFTER_MS) },
      resource: {
        sourceId: { contains: `/${CMO_BRAND_MEDIA_FOLDER}/` },
        NOT: [
          ...HOMEPAGE_FILES.map((name) => ({
            sourceId: { endsWith: `/${CMO_BRAND_MEDIA_FOLDER}/${name}` },
          })),
          { sourceId: { contains: `/${CMO_BRAND_LOGO_FOLDER}/` } },
          { sourceId: { contains: `/${CMO_BRAND_SITE_FOLDER}/` } },
          ...NOT_OWNER_FILES,
        ],
      },
    },
    select: { id: true },
  });
  if (recent) return;
  const drive = await cusoDrive(cuso);
  if (!drive) return;
  const site = new URL("/", cuso.websiteUrl);
  const robots = await readRobots(site.origin);
  const competitorPages = cmoCompetitorPages(brain.data);
  // A Project without logo files gets the site's logo read again, beside
  // the capture: a Cuso hired before DESIGN.md named the full logo.
  const hasLogo = await prisma.fileProjectLink.findFirst({
    where: {
      projectId: cuso.projectId,
      resource: {
        sourceId: { contains: `/${CMO_BRAND_LOGO_FOLDER}/` },
        NOT: NOT_OWNER_FILES,
      },
    },
    select: { id: true },
  });
  const logo = hasLogo
    ? null
    : import("@/services/cmo-brand-visual.service")
        .then(({ refreshCmoBrandLogo }) => refreshCmoBrandLogo(cuso))
        .catch(() => 0);
  const deadline = Date.now() + CAPTURE_BUDGET_MS;
  const inTime = () => Date.now() < deadline;
  const index: BrandIndex = { pages: [], sections: [] };
  const failures: SaveFailure[] = [];

  /**
   * Saves what one page of the brand gave, each file as it is ready. False
   * for an address that led to a page already saved (a guessed /pricing that
   * sends visitors home).
   */
  const saveOwnPage = async (label: string, capture: PageCapture) => {
    if (index.pages.some((page) => page.url === capture.url)) return false;
    const name = cmoFileSlug(label);
    index.pages.push({ name, url: capture.url, title: capture.title });
    await saveShot(
      drive,
      CMO_BRAND_MEDIA_FOLDER,
      name,
      capture.screenshot,
      failures,
    );
    if (capture.fullPage) {
      await saveShot(
        drive,
        `${CMO_BRAND_MEDIA_FOLDER}/Full pages`,
        name,
        capture.fullPage,
        failures,
      );
    }
    for (const [position, section] of capture.sections.entries()) {
      const file = [
        name,
        String(position + 1).padStart(2, "0"),
        section.kind,
        // A section without words (a video, a picture) is named by its kind.
        ...(/[a-z0-9]/i.test(section.title)
          ? [cmoFileSlug(section.title).slice(0, 40).replace(/-$/, "")]
          : []),
      ].join("-");
      index.sections.push({
        name: file,
        title: section.title,
        pageUrl: capture.url,
      });
      await saveShot(
        drive,
        `${CMO_BRAND_MEDIA_FOLDER}/Sections`,
        file,
        section.screenshot,
        failures,
      );
    }
    return true;
  };

  /** Where the capture is, so a failure says which step it ended in. */
  let step = "browser";
  let ownPagesMissed = 0;
  let stopped = false;
  try {
    const media = await withBrowser(
      async (browser: Browser) => {
        step = "home";
        const home = robots.allows("/")
          ? await capturePage(browser, site.href, {
              ...DESKTOP,
              fullScreens: FULL_PAGE_SCREENS,
              sections: HOME_SECTIONS,
            })
          : null;
        if (home) await saveOwnPage("Home", home);
        else if (robots.allows("/")) ownPagesMissed += 1;
        step = "pages";
        // The site's own header and footer say which pages matter; its sitemap
        // fills in what they leave out.
        const found = home
          ? [
              ...home.links.map((link) => link.url),
              ...(await readSitemapPages(site.origin, robots)),
            ]
          : [];
        const ownPages = cmoOwnPages(cuso.websiteUrl, brain.data, found)
          .slice(1)
          .filter((page) => robots.allows(new URL(page.url).pathname));
        const rest = await inBatches(ownPages, async (page) => {
          if (!inTime()) return null;
          const capture = await capturePage(browser, page.url, {
            ...DESKTOP,
            fullScreens: FULL_PAGE_SCREENS,
            sections: PAGE_SECTIONS,
          });
          if (!capture) ownPagesMissed += 1;
          return capture && (await saveOwnPage(page.label, capture))
            ? { label: page.label, capture }
            : null;
        });
        const own = [
          ...(home ? [{ label: "Home", capture: home }] : []),
          ...rest.filter(
            (entry): entry is { label: string; capture: PageCapture } =>
              entry !== null,
          ),
        ];
        step = "phones";
        await inBatches(index.pages, async (page) => {
          if (!inTime()) return;
          const phone = await capturePage(browser, page.url, {
            ...MOBILE,
            scale: PHONE_SCALE,
            fullScreens: PHONE_SCROLL_SCREENS,
          });
          if (phone && !(await isBlankShot(phone.screenshot))) {
            await saveShot(
              drive,
              CMO_BRAND_MEDIA_FOLDER,
              `${page.name}${MOBILE_SUFFIX}`,
              phone.screenshot,
              failures,
            );
            if (phone.fullPage) {
              await saveShot(
                drive,
                `${CMO_BRAND_MEDIA_FOLDER}/${PHONE_SCROLL_FOLDER}`,
                page.name,
                phone.fullPage,
                failures,
              );
            }
          }
        });
        step = "competitors";
        await inBatches(competitorPages, async (page) => {
          if (!inTime() || !(await readRobots(page.url)).allows("/")) return;
          const capture = await capturePage(browser, page.url);
          if (capture) {
            await saveShot(
              drive,
              `${CMO_BRAND_MEDIA_FOLDER}/Competitors`,
              page.name,
              capture.screenshot,
              failures,
            );
          }
        });
        step = "pictures";
        const seen = new Set<string>();
        const candidates = own
          .flatMap(({ label, capture }) =>
            (capture.images ?? []).filter(
              (image) =>
                !isCmoPeopleOrAvatarPicture({
                  alt: image.alt,
                  url: image.url,
                  pageLabel: label,
                }),
            ),
          )
          .filter((image) => {
            const key = image.url.split("?")[0] ?? image.url;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .slice(0, MAX_PICTURES);
        const pictures: { image: SiteImage; body: Buffer }[] = [];
        for (const image of candidates) {
          const picture = await downloadPicture(image);
          const body = picture ? await asJpeg(browser, picture) : null;
          if (body) pictures.push({ image, body });
        }
        return {
          pictures,
          videos: own.flatMap(({ capture }) => capture.videos ?? []),
        };
      },
      { signal: crawlSignal(deadline) },
    );
    step = "save pictures";
    const removed = await removedPictureWords(cuso.projectId);
    const slugs = media.pictures.map(({ image }) =>
      image.alt.trim() ? cmoFileSlug(image.alt) : NO_SLUG,
    );
    // Words several pictures share, or that did not survive as a slug, cannot
    // tell which one the owner had taken out: such a picture may come back.
    const namesOne = (slug: string) =>
      slug !== NO_SLUG && slugs.indexOf(slug) === slugs.lastIndexOf(slug);
    for (const [index, { image, body }] of media.pictures.entries()) {
      const words = slugs[index] ?? NO_SLUG;
      if (removed.has(words) && namesOne(words)) continue;
      const slot = String(index + 1).padStart(2, "0");
      // The alt text names the picture, so Cuso finds a product's photo.
      const filename = image.alt.trim()
        ? `${slot}-${cmoFileSlug(image.alt)}.jpg`
        : `picture-${slot}.jpg`;
      await saveCmoResearchFile(
        drive,
        { folder: CMO_BRAND_PICTURES_FOLDER, filename },
        body,
        "image/jpeg",
        failures,
      );
    }
    step = "videos";
    // After the browser closed: a video and Chromium never share the memory.
    const videos = await saveSiteVideos(drive, media.videos, failures);
    index.videos = videos.saved;
    if (videos.refused.length > 0) {
      emitCoreWarning(
        {
          operation: "cmo_brand_media",
          sokoBot: { id: sokoBotId },
          brandMedia: {
            step,
            videosSaved: videos.saved.length,
            videosRefused: videos.refused.length,
            refusal: videos.refused[0],
          },
        },
        {
          message: "Some of the site's videos were not kept",
          why: "A video did not download, was not a video file, passed the size cap or did not decode",
          fix: "The capture kept everything else. brandMedia.refusal names the first reason: unreachable, status, content_type, too_large or unusable.",
        },
      );
    }
  } catch (error) {
    stopped = true;
    // Pages can carry what the brand wrote: only the step, the counts and
    // the error's safe fields are logged.
    emitCoreWarning(
      {
        operation: "cmo_brand_media",
        sokoBot: { id: sokoBotId },
        brandMedia: {
          step,
          pagesRead: index.pages.length,
          sections: index.sections.length,
          ownPagesMissed,
        },
        failure: messageSafeErrorFields(error),
      },
      {
        message: "The brand capture stopped partway",
        why: "A step of the capture threw; what it saved before is kept",
        fix: "brandMedia.step names the step; at browser, the headless Chromium did not start. Cuso's next essentials save captures again.",
      },
    );
  } finally {
    await logo;
    // Written last and always, also after a capture that threw: it names
    // what was read. The backfill counts a page from the top down, not this.
    await saveCmoResearchFile(
      drive,
      { folder: CMO_BRAND_MEDIA_FOLDER, filename: INDEX_FILE },
      Buffer.from(JSON.stringify(index, null, 2)),
      "application/json",
      failures,
    );
    if (!stopped && ownPagesMissed > 0) {
      emitCoreWarning(
        {
          operation: "cmo_brand_media",
          sokoBot: { id: sokoBotId },
          brandMedia: {
            step: "pages",
            pagesRead: index.pages.length,
            ownPagesMissed,
          },
        },
        {
          message: "Some of the brand's pages did not load for the capture",
          why: "The headless browser returned no capture for them",
          fix: "The capture kept every page that loaded. If no page loads for any site, check the headless Chromium on Core.",
        },
      );
    }
    if (failures.length > 0) {
      const first = failures[0] as SaveFailure;
      emitCoreWarning(
        {
          operation: "cmo_brand_media_save",
          sokoBot: { id: sokoBotId },
          brandMedia: {
            failed: failures.length,
            folder: first.folder.replace(CMO_BRAND_MEDIA_FOLDER, "") || "/",
            bytes: first.bytes,
          },
          failure: first.failure,
        },
        {
          message: "Some of the brand's research files could not be saved",
          why: "Saving a capture file to the Project's Files failed twice",
          fix: "The capture kept every other file. If it repeats, look up the error name and code under failure and the file size under brandMedia.",
        },
      );
    }
  }
  nudgeFileIndexing();
}
