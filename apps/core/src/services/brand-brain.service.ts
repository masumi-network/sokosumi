import type {
  BrandBrain as BrandBrainRecord,
  Prisma,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type BrandBrain,
  brandBrainSchema,
  CMO_BRAND_SECTION_KEYS,
  type CmoBrandAnswer,
  type CmoBrandFinding,
  type CmoBrandProfile,
  type CmoBrandQuestion,
  type CmoBrandSectionKey,
  type CmoSaveBrandBrainInput,
  cmoBrandProfileSchema,
  cmoSaveBrandBrainInputSchema,
  type StoredBrandBrainBody,
  storedBrandBrainSchema,
} from "@sokosumi/soko-bot";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import { keepAskedQuestions } from "@/helpers/question-answers";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import type { SaveStudioBrandCopy } from "@/schemas/studio-brand-kit.schema";

/**
 * The Project's Brand Brain (ADR 0062): one per Project, read by every bot in
 * it, edited and confirmed by any member of its Workspace. Callers check that
 * membership; nothing here is CMO's.
 */

/** As `brandBrainSchema` allows. */
const BRAND_BRAIN_QUESTIONS_MAX = 6;

export function parseBrandBrain(value: unknown): StoredBrandBrainBody | null {
  const parsed = storedBrandBrainSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The promise in one line, as CMO shows it. */
function promiseOf(brain: BrandBrain | null | undefined): string | undefined {
  return brain?.reveal?.positioning ?? brain?.summary;
}

export const BRAND_BRAIN_SELECT = {
  id: true,
  body: true,
  updatedAt: true,
  confirmedAt: true,
  confirmedBy: { select: { id: true, name: true } },
} as const satisfies Prisma.BrandBrainSelect;

export type StoredBrandBrain = Prisma.BrandBrainGetPayload<{
  select: typeof BRAND_BRAIN_SELECT;
}>;

export async function getBrandBrain(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<StoredBrandBrain | null> {
  return db.brandBrain.findUnique({
    where: { projectId },
    select: BRAND_BRAIN_SELECT,
  });
}

/**
 * Locks the Project's Brand Brain writes, existing row or not: section saves
 * run in parallel, and none may overwrite another.
 */
async function lockBrandBrain(tx: Prisma.TransactionClient, projectId: string) {
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
  return await tx.brandBrain.findUnique({
    where: { projectId },
    select: { body: true, updatedAt: true },
  });
}

/**
 * Merges a save into the Project's Brand Brain: sent sections replace theirs,
 * sent essentials replace the essentials. Until the essentials exist the
 * record holds only sections and nobody sees it yet.
 */
export async function saveBrandBrain(
  projectId: string,
  input: CmoSaveBrandBrainInput,
  db?: Prisma.TransactionClient,
  /**
   * Cuso's save: when his turn was asked, so only the corrections in its
   * brief close. A member's own edit closes the fix whenever it was asked.
   */
  options: { briefedAt?: Date; by?: "cuso" } = {},
): Promise<BrandBrainRecord> {
  const save = cmoSaveBrandBrainInputSchema.parse(input);
  const write = async (tx: Prisma.TransactionClient) => {
    const row = await lockBrandBrain(tx, projectId);
    const stored = storedBrandBrain(row?.body);
    const incoming = { ...save.brandBrain?.profile, ...save.sections };
    // Cuso's packet carries no findings; a section he rewrites keeps them.
    // The owner's fix is Core's: it stays, and closes once the answer changes.
    const kept = Object.fromEntries(
      Object.entries(incoming).map(([key, sent]) => {
        const before = stored.profile[key as CmoBrandSectionKey];
        if (!sent) return [key, sent];
        const { fix: _sent, ...section } = sent;
        // A correction asked while the turn wrote never reached it: it stays
        // open, so the next change picks it up.
        const briefed =
          !options.briefedAt ||
          (before?.fix &&
            Date.parse(before.fix.at) <= options.briefedAt.getTime());
        const fix = before?.fix && {
          ...before.fix,
          fixed:
            before.fix.fixed ||
            (section.answer !== before.answer && Boolean(briefed)),
        };
        return [
          key,
          {
            ...section,
            ...(section.findings.length === 0 && before
              ? { findings: before.findings }
              : {}),
            ...(fix ? { fix } : {}),
          },
        ];
      }),
    );
    const profile = cmoBrandProfileSchema.parse({
      ...stored.profile,
      ...kept,
    });
    const before = parseBrandBrain(stored);
    const { reveal, marketingToday } = save;
    let base: BrandBrain | StoredBrandBrainBody | null = before;
    if (save.brandBrain) {
      const {
        profile: _sentProfile,
        questions: _sentQuestions,
        ...restSent
      } = save.brandBrain;
      const definedSent = Object.fromEntries(
        Object.entries(restSent).filter(([, value]) => value !== undefined),
      );
      if (before) {
        base = brandBrainSchema.parse({ ...before, ...definedSent });
      } else {
        const parsedInitial = brandBrainSchema.safeParse(save.brandBrain);
        if (!parsedInitial.success) {
          const missingFields = [
            ...new Set(
              parsedInitial.error.issues
                .map((issue) => issue.path[0])
                .filter((field): field is string => typeof field === "string"),
            ),
          ];
          throw unprocessableEntity(
            missingFields.length > 0
              ? `Save the complete essentials in brandBrain first (missing or invalid: ${missingFields.join(", ")}).`
              : "Save the complete essentials in brandBrain first.",
          );
        }
        base = parsedInitial.data;
      }
    }
    const patchingQuestions = save.questions !== undefined;
    if (!base && (reveal || marketingToday || patchingQuestions)) {
      throw unprocessableEntity(
        "Save the essentials in brandBrain first; reveal, marketingToday and questions add to them.",
      );
    }
    // Essentials saved again without questions keep the stored ones: an empty
    // list would wipe what was asked and answered, and they would be asked
    // again.
    const sent = save.questions ?? save.brandBrain?.questions ?? [];
    const questions = withCorrections(
      sent.length > 0
        ? keepAskedQuestions(
            sent,
            before?.questions ?? [],
            BRAND_BRAIN_QUESTIONS_MAX,
          )
        : (before?.questions ?? []),
      before?.questions ?? [],
      rewrittenSections(stored.profile, profile),
    );
    const merged = base
      ? {
          ...base,
          ...(base.gtmModel === undefined && before?.gtmModel
            ? { gtmModel: before.gtmModel }
            : {}),
          ...(base.salesMotion === undefined && before?.salesMotion
            ? { salesMotion: before.salesMotion }
            : {}),
          ...(base.priceTier === undefined && before?.priceTier
            ? { priceTier: before.priceTier }
            : {}),
          ...(reveal ? { reveal } : {}),
          ...(marketingToday ? { marketingToday } : {}),
          questions,
        }
      : null;
    const superseded = new Set(before?.supersededQuestionIds ?? []);
    if (options.by !== "cuso") {
      for (const question of questions) {
        if (!question.answer) continue;
        const sentSection = incoming[question.section];
        if (!sentSection) continue;
        const prevSection = stored.profile[question.section];
        const nextSection = profile[question.section];
        const edited =
          sentSection.answer !== prevSection?.answer ||
          (sentSection.findings.length > 0 &&
            sectionFindingsChanged(
              prevSection?.findings,
              nextSection?.findings ?? [],
            ));
        if (!edited) continue;
        const point = answerFinding(question)?.point?.trim();
        if (!point) continue;
        const nextPoints = new Set(
          (nextSection?.findings ?? []).map((finding) => finding.point.trim()),
        );
        if (!nextPoints.has(point)) superseded.add(question.id);
      }
    }
    const questionIds = new Set(questions.map((question) => question.id));
    const supersededQuestionIds = [...superseded].filter((id) =>
      questionIds.has(id),
    );
    // Whose words the promise is: a member's rewrite marks it theirs, and
    // Cuso writing it again makes it his.
    const rewritten = promiseOf(merged) !== promiseOf(before);
    const promiseByOwner = rewritten
      ? options.by !== "cuso"
      : before?.promiseByOwner === true;
    const {
      promiseByOwner: _sent,
      supersededQuestionIds: _sentSuperseded,
      ...rest
    } = (merged ?? {}) as {
      promiseByOwner?: boolean;
      supersededQuestionIds?: string[];
    };
    const essentials = merged
      ? {
          ...rest,
          ...(promiseByOwner ? { promiseByOwner } : {}),
          ...(supersededQuestionIds.length > 0
            ? { supersededQuestionIds }
            : {}),
        }
      : null;
    const body = jsonInput(
      essentials ? { ...essentials, profile } : { profile },
    );
    const updatedAt = essentials ? { updatedAt: new Date() } : {};
    return tx.brandBrain.upsert({
      where: { projectId },
      create: { projectId, body, ...updatedAt },
      update: { body, ...updatedAt },
    });
  };
  return db ? write(db) : prisma.$transaction(write);
}

export async function saveStudioBrandCopy(
  projectId: string,
  copy: SaveStudioBrandCopy["copy"],
  version: string | null,
): Promise<string> {
  return await prisma.$transaction(async (tx) => {
    const row = await lockBrandBrain(tx, projectId);
    if ((row?.updatedAt?.toISOString() ?? null) !== version) {
      throw conflict("The brand kit changed. Reload it before saving.");
    }
    const existing = parseBrandBrain(row?.body);
    // The brand kit reads an unset tone as "": sending it back keeps the
    // stored one (SOKD-480). A Brand Brain can't be stored without one.
    const tone = copy.tone || existing?.voice.tone;
    if (!tone)
      throw unprocessableEntity(
        'copy.tone: this Project has no voice tone yet, and the brand kit can\'t be saved without one. Ask the person how the brand should sound (for example "Warm and direct") and send that as copy.tone.',
      );
    const body = jsonInput(
      storedBrandBrainSchema.parse({
        products: [],
        competitors: [],
        channels: [],
        profile: storedBrandBrain(row?.body).profile,
        ...existing,
        summary: copy.summary,
        audience: copy.audience,
        voice: {
          do: existing?.voice.do ?? [],
          dont: existing?.voice.dont ?? [],
          tone,
          examples: copy.approvedLines,
        },
      }),
    );
    const updatedAt = new Date(
      Math.max(Date.now(), (row?.updatedAt?.getTime() ?? 0) + 1),
    );
    await tx.brandBrain.upsert({
      where: { projectId },
      create: { projectId, body, updatedAt },
      update: { body, updatedAt },
    });
    return updatedAt.toISOString();
  });
}

function sectionFindingsChanged(
  before: readonly CmoBrandFinding[] | undefined,
  after: readonly CmoBrandFinding[],
): boolean {
  const prev = before ?? [];
  if (prev.length !== after.length) return true;
  return prev.some(
    (finding, index) => finding.point.trim() !== after[index]?.point.trim(),
  );
}

/**
 * The sections whose answer a save changed, and whose fix it closed: a no
 * answered while the turn wrote is still waiting, like its fix.
 */
function rewrittenSections(
  before: CmoBrandProfile,
  after: CmoBrandProfile,
): Set<CmoBrandSectionKey> {
  return new Set(
    CMO_BRAND_SECTION_KEYS.filter((key) => {
      const section = after[key];
      return (
        section &&
        section.answer !== before[key]?.answer &&
        (!section.fix || section.fix.fixed)
      );
    }),
  );
}

/**
 * A no waits for its section to be rewritten (by Cuso or a member); Core
 * alone keeps the flag, so whatever a save sends for it is ignored.
 */
function withCorrections(
  questions: CmoBrandQuestion[],
  stored: CmoBrandQuestion[],
  rewritten: ReadonlySet<CmoBrandSectionKey>,
): CmoBrandQuestion[] {
  return questions.map(({ corrected: _sent, ...question }) => {
    if (question.answer !== "no") return question;
    const waiting =
      stored.find((candidate) => candidate.id === question.id)?.corrected ===
      false;
    return {
      ...question,
      corrected: !waiting || rewritten.has(question.section),
    };
  });
}

/**
 * A section's waiting corrections, as the Brand Brain stores them: room for
 * a no's statement and the owner's whole note, twice over.
 */
const BRAND_FIX_NOTE_MAX = 2_000;

/**
 * The owner says one section is wrong: the fix waits on that section until
 * Cuso (or a member) rewrites its answer. A second fix before then adds to
 * the first. The other sections are not touched.
 */
export async function requestBrandBrainFix(
  projectId: string,
  input: { section: CmoBrandSectionKey; note: string },
  db?: Prisma.TransactionClient,
): Promise<BrandBrain> {
  const write = async (tx: Prisma.TransactionClient) => {
    const brain = parseBrandBrain((await lockBrandBrain(tx, projectId))?.body);
    if (!brain) {
      throw notFound("That section is not in the Brand Brain");
    }
    // Sectionless Brand tiles (Your look, Profiles) queue under marketing even
    // when research did not populate that section yet.
    const section = brain.profile[input.section] ?? {
      answer: "Not captured yet.",
      findings: [],
      openQuestions: [],
    };
    const open = section.fix && !section.fix.fixed ? section.fix.note : null;
    const note = open ? `${open} ${input.note}` : input.note;
    // Cut to fit, the newest correction would be lost while the owner reads
    // that it was taken.
    if (note.length > BRAND_FIX_NOTE_MAX)
      throw conflict(
        "This section already has a correction waiting for Cuso, and this one does not fit beside it. Wait until he has rewritten the section, or say it in fewer words.",
      );
    const fix = {
      note,
      // PostgreSQL time, like the createdAt of the turn that is briefed on it.
      at: (await databaseNow(tx)).toISOString(),
      fixed: false,
    };
    const fixed = {
      ...brain,
      profile: { ...brain.profile, [input.section]: { ...section, fix } },
    };
    await tx.brandBrain.update({
      where: { projectId },
      data: { body: jsonInput(fixed) },
    });
    return fixed;
  };
  return db ? write(db) : prisma.$transaction(write);
}

/**
 * Takes one correction back out of a section's open fix, when the owner
 * changes the answer that asked for it. A fix left with nothing in it closes.
 */
export async function withdrawBrandBrainFix(
  projectId: string,
  input: { section: CmoBrandSectionKey; note: string },
  db?: Prisma.TransactionClient,
): Promise<void> {
  const write = async (tx: Prisma.TransactionClient) => {
    const brain = parseBrandBrain((await lockBrandBrain(tx, projectId))?.body);
    const section = brain?.profile[input.section];
    const fix = section?.fix;
    if (
      !brain ||
      !section ||
      !fix ||
      fix.fixed ||
      !fix.note.includes(input.note)
    )
      return;
    const note = fix.note.replace(input.note, "").replace(/\s+/g, " ").trim();
    const withdrawn = {
      ...brain,
      profile: {
        ...brain.profile,
        [input.section]: {
          ...section,
          fix: note ? { ...fix, note } : { ...fix, fixed: true },
        },
      },
    };
    await tx.brandBrain.update({
      where: { projectId },
      data: { body: jsonInput(withdrawn) },
    });
  };
  await (db ? write(db) : prisma.$transaction(write));
}

/** The sections the owner fixed that Cuso has not rewritten yet. */
export function brandBrainOpenFixes(
  brain: BrandBrain,
): { section: CmoBrandSectionKey; note: string; at: string }[] {
  return CMO_BRAND_SECTION_KEYS.flatMap((key) => {
    const fix = brain.profile[key]?.fix;
    return fix && !fix.fixed
      ? [{ section: key, note: fix.note, at: fix.at }]
      : [];
  });
}

/** The answers whose sections still say what the owner said is not true. */
export function brandBrainCorrections(brain: BrandBrain): CmoBrandQuestion[] {
  return brain.questions.filter(
    (question) => question.answer === "no" && question.corrected === false,
  );
}

/**
 * What an answer adds to its section: a yes confirms the statement (with the
 * owner's details), a no records what is true instead or, without a note,
 * that the statement is not, and a not sure adds only the owner's details.
 */
function answerFinding(question: CmoBrandQuestion): CmoBrandFinding | null {
  const point =
    question.answer === "yes"
      ? confirmed(question.statement, question.note)
      : question.answer === "no"
        ? (question.note ?? notTrue(question.statement))
        : question.note;
  return point
    ? {
        point,
        evidence: "fact",
        confidence: "high",
        asOf: new Date().toISOString().slice(0, 7),
      }
    : null;
}

function notTrue(statement: string): string {
  return `Not true: ${statement}`.slice(0, 400);
}

function confirmed(statement: string, note: string | undefined): string {
  return note ? `${statement} (${note})`.slice(0, 400) : statement;
}

/**
 * A member checked the Brand Brain: records who and when, replacing an
 * earlier confirmation, so bots know a person read it.
 */
export async function confirmBrandBrain(
  projectId: string,
  userId: string,
): Promise<StoredBrandBrain> {
  const current = await getBrandBrain(projectId);
  if (!parseBrandBrain(current?.body)) {
    throw conflict("The Brand Brain is still being built");
  }
  return prisma.brandBrain.update({
    where: { projectId },
    data: { confirmedAt: new Date(), confirmedByUserId: userId },
    select: BRAND_BRAIN_SELECT,
  });
}

/**
 * A member's answer to one of the Brand Brain's yes/no questions. It is
 * stored on the question and lands in its section as a confirmed finding
 * (replacing what an earlier answer to the same question put there), so every
 * later plan and post reads it.
 */
export async function answerBrandBrainQuestion(
  projectId: string,
  input: { questionId: string; answer: CmoBrandAnswer; note?: string },
  db?: Prisma.TransactionClient,
): Promise<{ asked: CmoBrandQuestion; answered: CmoBrandQuestion }> {
  const write = async (tx: Prisma.TransactionClient) => {
    const brain = parseBrandBrain((await lockBrandBrain(tx, projectId))?.body);
    const question = brain?.questions.find(
      (candidate) => candidate.id === input.questionId,
    );
    if (!brain || !question) {
      throw notFound("That question is not in the Brand Brain");
    }
    const { corrected: _earlier, note: _previousNote, ...asked } = question;
    const note = input.note?.trim();
    const answered: CmoBrandQuestion = {
      ...asked,
      answer: input.answer,
      // Any answer may carry the owner's details, not only a no.
      ...(note ? { note } : {}),
      // A no stays open until its section says what is true instead.
      ...(input.answer === "no" ? { corrected: false } : {}),
    };
    const earlier = [
      question.statement,
      notTrue(question.statement),
      question.note,
      confirmed(question.statement, question.note),
    ].filter(Boolean);
    const section = brain.profile[question.section];
    const finding = answerFinding(answered);
    const findings = [
      ...(finding ? [finding] : []),
      ...(section?.findings ?? []).filter(
        (candidate) => !earlier.includes(candidate.point),
      ),
    ].slice(0, 6);
    const updatedSection = section
      ? { ...section, findings }
      : finding
        ? { answer: finding.point, findings, openQuestions: [] }
        : null;
    const profile = {
      ...brain.profile,
      ...(updatedSection ? { [question.section]: updatedSection } : {}),
    };
    const { supersededQuestionIds: prevSuperseded, ...brainWithoutSuperseded } =
      brain;
    const supersededQuestionIds = (prevSuperseded ?? []).filter(
      (id) => id !== question.id,
    );
    await tx.brandBrain.update({
      where: { projectId },
      data: {
        body: jsonInput({
          ...brainWithoutSuperseded,
          ...(supersededQuestionIds.length > 0
            ? { supersededQuestionIds }
            : {}),
          profile,
          questions: brain.questions.map((candidate) =>
            candidate.id === question.id ? answered : candidate,
          ),
        }),
      },
    });
    return { asked: question, answered };
  };
  return db ? write(db) : prisma.$transaction(write);
}

/** A saved profile section at a glance. */
export interface CmoSectionHeadline {
  key: CmoBrandSectionKey;
  headline: string;
}

/**
 * The profile sections a stored Brand Brain holds, in profile order, each with
 * its headline (the answer when a section was saved without one).
 */
export function brandBrainSectionHeadlines(
  value: unknown,
): CmoSectionHeadline[] {
  const { profile } = storedBrandBrain(value);
  return CMO_BRAND_SECTION_KEYS.flatMap((key) => {
    const section = profile[key];
    return section
      ? [{ key, headline: section.headline || section.answer }]
      : [];
  });
}

/** The profile sections a stored Brand Brain holds, in profile order. */
export function brandBrainSectionsSaved(value: unknown): CmoBrandSectionKey[] {
  return brandBrainSectionHeadlines(value).map(({ key }) => key);
}

function storedBrandBrain(value: unknown): { profile: CmoBrandProfile } {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const profile = cmoBrandProfileSchema.safeParse(record.profile ?? {});
  return { ...record, profile: profile.success ? profile.data : {} };
}

/** Key business sections whose concrete findings stay in the compact packet. */
const KEY_FINDING_SECTIONS: ReadonlySet<CmoBrandSectionKey> = new Set([
  "offer",
  "pricing",
  "problems",
  "value",
  "positioning",
  "company",
  "sales",
]);
/** Non-owner key findings kept per key section so the packet stays bounded. */
const MAX_KEY_FINDING_POINTS = 4;

/**
 * Owner-confirmed facts: answers from `answerBrandBrainQuestion` and facts
 * added or confirmed in the Brand Brain UI (`ownerFinding`) carry high
 * confidence with no external sourceUrl and typically no implication.
 */
function isOwnerConfirmedFinding(
  finding: CmoBrandFinding,
  answeredPoints: ReadonlySet<string>,
): boolean {
  const point = finding.point?.trim();
  if (!point) return false;
  if (answeredPoints.has(point)) return true;
  return (
    finding.evidence === "fact" &&
    finding.confidence === "high" &&
    !finding.sourceUrl
  );
}

/**
 * The Brand Brain as a turn reads it: each section's headline, answer,
 * owner-confirmed facts (even without an implication), key business findings,
 * what its findings mean and its open questions. Full evidence metadata stays
 * stored so a full profile never overflows a context packet.
 */
export function compactBrandBrain(
  brain: BrandBrain | null,
): Record<string, unknown> | null {
  if (!brain) return null;
  const superseded = new Set(
    (brain as StoredBrandBrainBody).supersededQuestionIds ?? [],
  );
  const answeredPoints = new Set<string>();
  const answeredBySection = new Map<CmoBrandSectionKey, string[]>();
  for (const question of brain.questions ?? []) {
    if (!question.answer || superseded.has(question.id)) continue;
    const point = answerFinding(question)?.point?.trim();
    if (!point) continue;
    answeredPoints.add(point);
    const list = answeredBySection.get(question.section) ?? [];
    if (!list.includes(point)) list.push(point);
    answeredBySection.set(question.section, list);
  }

  const profileKeys = new Set<string>(Object.keys(brain.profile ?? {}));
  for (const key of answeredBySection.keys()) profileKeys.add(key);

  const profile = Object.fromEntries(
    [...profileKeys].flatMap((key) => {
      const sectionKey = key as CmoBrandSectionKey;
      const section = brain.profile?.[sectionKey];
      const answered = answeredBySection.get(sectionKey) ?? [];
      if (!section && answered.length === 0) return [];
      const findings = section?.findings ?? [];
      const ownerFacts: string[] = [];
      const addFact = (list: string[], raw: string | undefined) => {
        const text = raw?.trim();
        if (text && !list.includes(text)) list.push(text);
      };
      for (const finding of findings) {
        if (isOwnerConfirmedFinding(finding, answeredPoints)) {
          addFact(ownerFacts, finding.point);
        }
      }
      for (const point of answered) addFact(ownerFacts, point);

      const facts = [...ownerFacts];
      if (KEY_FINDING_SECTIONS.has(sectionKey)) {
        let added = 0;
        for (const finding of findings) {
          if (added >= MAX_KEY_FINDING_POINTS) break;
          if (finding.evidence !== "fact" || finding.confidence === "low")
            continue;
          const point = finding.point?.trim();
          if (!point || facts.includes(point)) continue;
          facts.push(point);
          added += 1;
        }
      }

      return [
        [
          key,
          {
            ...(section?.headline !== undefined
              ? { headline: section.headline }
              : {}),
            answer: section?.answer ?? ownerFacts[0] ?? "",
            ...(facts.length > 0 ? { facts } : {}),
            soWhat: findings
              .map((finding) => finding.implication)
              .filter(Boolean)
              .slice(0, 2),
            openQuestions: section?.openQuestions ?? [],
            findingsStored: findings.length,
          },
        ],
      ];
    }),
  );
  // Answered questions are already preserved in their sections' `facts`.
  const questions = (brain.questions ?? []).filter(
    (question) => !question.answer,
  );
  // Core's own marks stay out: Cuso reads what he and the owner wrote.
  const {
    promiseByOwner: _owner,
    supersededQuestionIds: _superseded,
    ...essentials
  } = brain as StoredBrandBrainBody;
  return { ...essentials, profile, questions };
}
