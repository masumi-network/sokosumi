/**
 * Texts of one month that say what an earlier one says, by meaning: a month
 * once repeated four messages across 45 posts, in other words each time, so
 * shared words missed it. A repeat is a quality problem, not a safety one,
 * so when the embedding model fails the check is skipped.
 */
import { createHash } from "node:crypto";
import { type EmbedTexts, embedTexts } from "@/lib/embeddings";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";

/**
 * Cosine similarity at which two texts say one thing, measured on real
 * months (`scripts/calibrate-repeats.mts`); an absolute cutoff, since a
 * brand short on facts has a high median and repeats the most.
 * Titles: in 11 brands' months same-brand pairs sit at a median of 0.47 to
 * 0.55; at 0.86 or above they are rewordings ("Make the first email
 * relevant" / "How to write a relevant first email", 0.935), below it
 * distinct pieces start ("See what the Email plan includes" / "Start an
 * Email plan trial", 0.851).
 * Posts: begin.is's 39-post month (median 0.69) recycled about ten claims;
 * at 0.88, 12 of its 15 refused saves still repeat a post (0.90 to 0.97)
 * and the two that shared only words pass (0.66, 0.70); below it the
 * same-topic posts with their own point start.
 */
export const REPEAT_CUTOFF = { title: 0.86, post: 0.88, claim: 0.86 } as const;

/** Embeddings by text hash, so a month's siblings are embedded once per process. */
const cache = new Map<string, number[]>();
const MAX_CACHED = 2_000;
/** Texts per embedding call. */
const BATCH = 50;
/**
 * How long a check waits on the model before it lets the text through; an
 * answer that comes later still fills the cache for the next check.
 */
const WAIT_MS = 8_000;

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  return dot / Math.sqrt(leftNorm * rightNorm || 1);
}

async function embedAll(
  texts: readonly string[],
  embed: EmbedTexts,
): Promise<{ vectors: Map<string, number[]>; costUsd: number }> {
  const keys = texts.map(hash);
  const missing = [
    ...new Map(
      texts
        .map((text, index) => [keys[index] ?? "", text] as const)
        .filter(([key]) => !cache.has(key)),
    ),
  ];
  const results = await Promise.all(
    Array.from({ length: Math.ceil(missing.length / BATCH) }, (_, batch) => {
      const slice = missing.slice(batch * BATCH, (batch + 1) * BATCH);
      return embed(slice.map(([, text]) => text)).then((result) => ({
        slice,
        result,
      }));
    }),
  );
  let costUsd = 0;
  for (const { slice, result } of results) {
    costUsd += result.costUsd;
    slice.forEach(([key], index) => {
      const vector = result.embeddings[index];
      if (vector) cache.set(key, vector);
    });
  }
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  const vectors = new Map<string, number[]>();
  for (const key of keys) {
    const vector = cache.get(key);
    if (vector) vectors.set(key, vector);
  }
  return { vectors, costUsd };
}

/** The texts' vectors within the wait, or null: the check is then skipped. */
async function embedWithin(
  texts: readonly string[],
  kind: string,
  embed: EmbedTexts,
): Promise<Awaited<ReturnType<typeof embedAll>> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const embedding = embedAll(texts, embed);
    embedding.catch(() => {});
    return await Promise.race([
      embedding,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${WAIT_MS} ms`)),
          WAIT_MS,
        );
      }),
    ]);
  } catch (error) {
    // The texts are the owner's: the event keeps only what the error is.
    emitCoreWarning(
      { operation: "repeats_check", kind },
      {
        message: "Repeat check skipped: the embedding model did not answer",
        why: "The embedding call failed or took longer than the check waits",
        fix: "Nothing to do for this save. If it happens on every save, check the AI Gateway embedding model.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How close `text` is to each of `others` by meaning (cosine, 0 to 1), or
 * null when the embedding model did not answer.
 */
export async function similarities(
  text: string,
  others: readonly string[],
  embed: EmbedTexts = embedTexts,
): Promise<{ scores: number[] | null; costUsd: number }> {
  const trimmed = [text, ...others].map((item) => item.trim());
  if (trimmed.some((item) => !item)) return { scores: null, costUsd: 0 };
  const embedded = await embedWithin(trimmed, "similarity", embed);
  const own = embedded?.vectors.get(hash(trimmed[0] ?? ""));
  if (!embedded || !own) return { scores: null, costUsd: 0 };
  const scores = trimmed.slice(1).map((item) => {
    const theirs = embedded.vectors.get(hash(item));
    return theirs ? cosine(own, theirs) : 0;
  });
  return { scores, costUsd: embedded.costUsd };
}

const TITLE_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "our",
  "over",
  "that",
  "the",
  "their",
  "this",
  "to",
  "under",
  "with",
  "your",
]);

function normalizeTitleTokens(text: string): string[] {
  const expanded = text
    .toLowerCase()
    .replace(/['’`]/g, "'")
    .replace(/\baren't\b/g, "are not")
    .replace(/\bisn't\b/g, "is not")
    .replace(/\bdon't\b/g, "do not")
    .replace(/\bdoesn't\b/g, "does not")
    .replace(/\bwon't\b/g, "will not")
    .replace(/\bcan't\b/g, "can not")
    .replace(/\bcannot\b/g, "can not")
    .replace(/\bdidn't\b/g, "did not")
    .replace(/\bhaven't\b/g, "have not")
    .replace(/\bhasn't\b/g, "has not")
    .replace(/\bshouldn't\b/g, "should not")
    .replace(/\bwouldn't\b/g, "would not")
    .replace(/\bwasn't\b/g, "was not")
    .replace(/\bweren't\b/g, "were not")
    .replace(/\bit's\b/g, "it is")
    .replace(/\bthat's\b/g, "that is")
    .replace(/\bthere's\b/g, "there is")
    .replace(/[^\p{L}\p{N}\s]/gu, " ");
  return expanded
    .split(/\s+/)
    .filter((token) => token.length > 0 && !TITLE_STOP_WORDS.has(token));
}

function lexicalTitleRepeatOf(
  tokens: readonly string[],
  earlierList: readonly (readonly string[])[],
): number | null {
  if (tokens.length < 3) return null;
  const setA = new Set(tokens);
  const keyA = tokens.join(" ");
  let best: number | null = null;
  let bestScore = 0;
  for (let prev = 0; prev < earlierList.length; prev++) {
    const prevTokens = earlierList[prev]!;
    if (prevTokens.length < 3) continue;
    if (keyA === prevTokens.join(" ")) return prev;
    const setB = new Set(prevTokens);
    let shared = 0;
    for (const token of setA) {
      if (setB.has(token)) shared += 1;
    }
    if (shared < 3) continue;
    const union = setA.size + setB.size - shared;
    const jaccard = union > 0 ? shared / union : 0;
    const containment = shared / Math.min(setA.size, setB.size);
    if (jaccard >= 0.65 || (shared >= 4 && containment >= 0.8)) {
      const score = Math.max(jaccard, containment);
      if (score > bestScore) {
        best = prev;
        bestScore = score;
      }
    }
  }
  return best;
}

/**
 * For each text, the index of the earlier text it says again (the closest
 * one at or above the cutoff), or null. Blank texts are never repeats.
 */
export async function findRepeats(
  texts: readonly string[],
  kind: keyof typeof REPEAT_CUTOFF,
  embed: EmbedTexts = embedTexts,
): Promise<{ repeats: (number | null)[]; costUsd: number }> {
  const trimmed = texts.map((text) => text.trim());
  const none = { repeats: trimmed.map(() => null), costUsd: 0 };
  const filled = trimmed.filter(Boolean);
  if (filled.length < 2) return none;

  const lexicalRepeats: (number | null)[] = trimmed.map(() => null);
  if (kind === "title") {
    const tokenized: string[][] = [];
    for (let index = 0; index < trimmed.length; index++) {
      const tokens = trimmed[index]
        ? normalizeTitleTokens(trimmed[index]!)
        : [];
      lexicalRepeats[index] = lexicalTitleRepeatOf(tokens, tokenized);
      tokenized.push(tokens);
    }
  }

  const embedded = await embedWithin(filled, kind, embed);
  if (!embedded) return { repeats: lexicalRepeats, costUsd: 0 };
  const vectorOf = (text: string) =>
    text ? embedded.vectors.get(hash(text)) : undefined;
  const repeats = trimmed.map((text, index) => {
    if (lexicalRepeats[index] !== null) return lexicalRepeats[index]!;
    const own = vectorOf(text);
    if (!own) return null;
    let closest: { index: number; score: number } | null = null;
    for (let earlier = 0; earlier < index; earlier++) {
      const theirs = vectorOf(trimmed[earlier] ?? "");
      if (!theirs) continue;
      const score = cosine(own, theirs);
      if (score >= REPEAT_CUTOFF[kind] && score > (closest?.score ?? 0))
        closest = { index: earlier, score };
    }
    return closest?.index ?? null;
  });
  return { repeats, costUsd: embedded.costUsd };
}
