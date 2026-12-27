import { ssrfSafeFetch } from "@sokosumi/net";
import prisma from "@/lib/db/prisma";
import type {
  SpotCheckInput,
  SpotCheckResult,
} from "@/schemas/cmo-spot-check.schema";
import {
  CmoConflictError,
  CmoForbiddenError,
  type CusoTarget,
  requireCuso,
} from "./cmo-cuso.service";
import { pageText } from "./cmo-seo-page-text";
import { pageElementTexts } from "./cmo-seo-verify.service";
import { observations, searchIntent } from "./cmo-spot-check-intent";
import { checkPageSearch, checkRepository } from "./cmo-spot-check-sources";

async function readHtml(url: string) {
  const response = await ssrfSafeFetch(url, {
    redirect: "manual",
    maxResponseBytes: 2_000_000,
    signal: AbortSignal.timeout(10000),
    headers: { "user-agent": "Mozilla/5.0 (compatible; CMO.XYZ page check)" },
  });
  return response.status === 200 &&
    /^text\/html\b/i.test(response.headers.get("content-type") ?? "")
    ? response.text()
    : null;
}

// Cuso can remain active while the project closes. Its membership check
// alone also permits test copies, which must not inherit private access.
async function spotCheckProject(target: CusoTarget) {
  const cuso = await requireCuso(target);
  const project = await prisma.project.findUnique({
    where: {
      id: target.projectId,
      workspaceId: cuso.workspaceId,
      closedAt: null,
      closingAt: null,
      testCopyOfProjectId: null,
    },
    select: { id: true },
  });
  if (!project)
    throw new CmoForbiddenError("This project is unavailable for checks.");
  return cuso;
}

export async function checkCmoEvidence(
  target: CusoTarget,
  input: SpotCheckInput,
): Promise<SpotCheckResult> {
  const cuso = await spotCheckProject(target);
  const site = URL.parse(cuso.websiteUrl);
  const url = input.purpose === "seo" ? URL.parse(input.page) : site;
  if (
    !site ||
    !url ||
    !/^https?:$/.test(site.protocol) ||
    site.username ||
    site.password ||
    url.protocol !== site.protocol ||
    url.origin !== site.origin ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new CmoConflictError("Choose a page on the project website.");
  const page = url.href;
  // Allow boundaries beside scripts that do not separate words with spaces.
  // Script_Extensions includes the shared Japanese prolonged sound mark.
  const unspaced =
    /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/gu;
  const words = (value: string) =>
    value
      .normalize("NFC")
      .toLowerCase()
      .replace(unspaced, " $& ")
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .trim();
  const phrase = words(input.phrase);
  if (!phrase) throw new CmoConflictError("Enter a phrase to compare.");
  const matches = (text: string) =>
    (" " + words(text) + " ").includes(" " + phrase + " ");
  const crawl = readHtml(page).catch(() => null);
  const source = input.source;
  const homepage =
    source?.access === "public"
      ? page === site.href
        ? crawl
        : readHtml(site.href).catch(() => null)
      : null;
  const [raw, fileCheck, searchCheck] = await Promise.all([
    crawl,
    source
      ? Promise.resolve(homepage)
          .then((home) =>
            checkRepository(cuso, target.userId, source, home, matches),
          )
          .catch(() => "unavailable" as const)
      : ("not_requested" as const),
    input.purpose === "seo" && input.searchConsole
      ? checkPageSearch(cuso, target.userId, page, matches).catch(() => null)
      : null,
  ]);
  // Recheck both grants after the slowest provider finishes. An earlier result
  // must not survive a disconnect while another source was still in flight.
  const [current, repository, search] = await Promise.all([
    spotCheckProject(target),
    typeof fileCheck === "function"
      ? fileCheck().catch(() => "unavailable" as const)
      : fileCheck,
    searchCheck ? searchCheck().catch(() => null) : null,
  ]);
  if (
    current.sokoBotId !== cuso.sokoBotId ||
    current.workspaceId !== cuso.workspaceId ||
    current.websiteUrl !== cuso.websiteUrl
  )
    throw new CmoForbiddenError("The project changed. Run the check again.");
  const title = raw ? (pageElementTexts(raw, "title")[0] ?? "") : "";
  const description = raw
    ? (pageElementTexts(raw, "description")[0] ?? "")
    : "";
  const heading = raw ? (pageElementTexts(raw, "h1")[0] ?? "") : "";
  const html = raw
    ? {
        title: title.slice(0, 240),
        description: description.slice(0, 320),
        inDescription: matches(description),
        heading: heading.slice(0, 240),
        inTitle: matches(title),
        inHeading: matches(heading),
        inBody: matches(pageText(raw, true)),
        intent: searchIntent(title + " " + heading),
      }
    : null;
  const evidence = { page, phrase: input.phrase, repository, html, search };
  return { ...evidence, observations: observations(input, evidence) };
}
