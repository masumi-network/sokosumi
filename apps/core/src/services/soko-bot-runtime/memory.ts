import { createHash } from "node:crypto";
import { type Prisma } from "@sokosumi/database";
import {
  createEmptySokoBotMemory,
  getSokoBotVersion,
  keepUnnamedSokoBotRules,
  sokoBotMemoryUpdateInputSchema as memoryUpdateInputSchema,
  parseSokoBotMemory,
  renderSokoBotMemory,
  SOKO_BOT_DROPPED_HEADING,
  SOKO_BOT_MEMORY_LIMITS,
  type SokoBotDroppedRule,
  type SokoBotMemory,
  type SokoBotRestoredRule,
  sanitizeSokoBotMemoryMarkdown,
  settleSokoBotRuleEvidence,
  sokoBotMemoryDrops,
  sokoBotMemoryNotKept,
  trustedSokoBotRules,
  withoutSokoBotRuleEvidence,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { tryUseLogger } from "@/lib/evlog";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import { storedSystemKey } from "@/lib/soko-bot/system-routes";
import { TOOL_RESULT_SHORTENED_EVENT } from "@/lib/soko-bot/tool-result-fit";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { type RuntimeOperations } from "./operations";

/**
 * The source of a memory revision whose rule evidence Core settled
 * (`settleSokoBotRuleEvidence`). Evidence in any other revision is a
 * writer's word and is not trusted.
 */
export const SOKO_BOT_SETTLED_MEMORY_SOURCE = "runtime_rules";

export function hashMemory(markdown: string): string {
  return createHash("sha256").update(markdown).digest("hex");
}

/**
 * The bot's memory as read_memory returns it: the newest revision, or the
 * one a replayed read pinned. A replay rereads it, because the stored result
 * is cut at 16 KB and would hand the model a preview without the document.
 */
export async function readMemory(
  sokoBotId: string,
  revisionId?: string,
): Promise<{
  id: string;
  version: number;
  hash: string;
  markdown: string;
} | null> {
  const revision = await prisma.sokoBotMemoryRevision.findFirst({
    where: { sokoBotId, ...(revisionId ? { id: revisionId } : {}) },
    orderBy: { version: "desc" },
    select: { id: true, version: true, hash: true, markdown: true },
  });
  if (!revision) return null;
  const markdown = sanitizeSokoBotMemoryMarkdown(revision.markdown);
  return { ...revision, markdown, hash: hashMemory(markdown) };
}

/**
 * The context packet shows at most part of a long memory, and update_memory
 * replaces the whole document: a write built from that part would erase the
 * rest. Such a turn reads its memory first.
 */
async function requireWholeMemorySeen(
  tx: Prisma.TransactionClient,
  turnId: string,
): Promise<void> {
  const snapshot = await tx.sokoBotContextSnapshot.findUnique({
    where: { turnId },
    select: { omissions: true },
  });
  const omitted = (snapshot?.omissions as Record<string, unknown> | null)
    ?.memory;
  if (typeof omitted !== "number" || omitted <= 0) return;
  // One query at a time: an interactive transaction runs no two at once.
  const reads = await tx.sokoBotToolCall.findMany({
    // A script's read (`script:` id) reached a script, not the model.
    where: {
      turnId,
      capability: "read_memory",
      status: "COMPLETED",
      NOT: { toolCallId: { startsWith: "script:" } },
    },
    select: { toolCallId: true },
  });
  const shortened = await tx.sokoBotRuntimeEvent.findMany({
    where: { turnId, type: TOOL_RESULT_SHORTENED_EVENT },
    select: { data: true },
  });
  const cut = new Set(
    shortened.map(
      (event) => (event.data as { callId?: unknown } | null)?.callId,
    ),
  );
  if (!reads.some((read) => !cut.has(read.toolCallId)))
    throw new SokoBotRuntimeValidationError(
      "Nothing was saved: your context showed only part of your memory, and update_memory replaces all of it. Call read_memory, then save the whole document with your change.",
    );
}

type KeptRules = Pick<
  ReturnType<typeof keepUnnamedSokoBotRules>,
  "restored" | "dropped" | "stillWritten"
>;

/**
 * The Decisions earlier saves of this turn removed, as they stood. A writer
 * that listed a rule by mistake writes it again once it reads what went, and
 * the rule then gets back the evidence it had.
 */
async function rulesDroppedThisTurn(
  tx: Prisma.TransactionClient,
  turnId: string,
): Promise<string[]> {
  const saves = await tx.sokoBotToolCall.findMany({
    where: { turnId, capability: "update_memory", status: "COMPLETED" },
    select: { result: true },
  });
  return saves.flatMap(({ result }) => {
    const dropped =
      result && typeof result === "object" && !Array.isArray(result)
        ? result.dropped
        : undefined;
    return Array.isArray(dropped)
      ? dropped.flatMap((rule) =>
          rule &&
          typeof rule === "object" &&
          !Array.isArray(rule) &&
          rule.section === "decisions" &&
          typeof rule.rule === "string"
            ? [rule.rule]
            : [],
        )
      : [];
  });
}

const SECTION_NAMES = { decisions: "Decisions", preferences: "Preferences" };
const HOW_TO_DROP = `under "## ${SOKO_BOT_DROPPED_HEADING}" as "<the rule> Reason: <why>"`;
const KEPT_BECAUSE: Record<SokoBotRestoredRule["why"], string> = {
  unnamed: `not listed under "## ${SOKO_BOT_DROPPED_HEADING}"`,
  no_reason: "listed without a reason",
  no_quote:
    "the reason does not give, in double quotes, the words that changed it",
};

const namedRules = (restored: readonly SokoBotRestoredRule[]): string[] =>
  restored.map(
    ({ section, rule, why }) =>
      `${SECTION_NAMES[section]}: "${rule}" (${KEPT_BECAUSE[why]})`,
  );

function keptRulesDoNotFit(restored: readonly SokoBotRestoredRule[]): string {
  return `Nothing was saved: these saved rules were left out of what you wrote, and with them memory is over its limit: ${namedRules(restored).join("; ")}. Merge or shorten entries, or list a rule you mean to remove ${HOW_TO_DROP}, and save again.`;
}

/** A section may not grow past its limit by the rules Core kept in it. */
function requireRoomForKeptRules(
  kept: ReturnType<typeof keepUnnamedSokoBotRules>,
): void {
  const over = (["decisions", "preferences"] as const).filter(
    (section) =>
      kept[section].length > SOKO_BOT_MEMORY_LIMITS.maxEntriesPerSection,
  );
  if (over.length === 0) return;
  throw new Error(
    keptRulesDoNotFit(
      kept.restored.filter(({ section }) => over.includes(section)),
    ),
  );
}

/**
 * A save's result with what happened to rules: the ones it removed and the
 * ones Core put back. They come before the document and in one text, because
 * a result near the memory limit is shortened from its end and its lists.
 */
function withRuleNotes<T extends { markdown: string; note?: string }>(
  result: T,
  rules: KeptRules,
) {
  if (
    !rules.restored.length &&
    !rules.dropped.length &&
    !rules.stillWritten.length
  )
    return result;
  const { markdown, note, ...head } = result;
  const both = rules.stillWritten.length
    ? `You listed these under "## ${SOKO_BOT_DROPPED_HEADING}" and wrote them in memory all the same, so they stay: ${rules.stillWritten.map((rule) => `"${rule}"`).join("; ")}. To remove one, save again without it in its section.`
    : undefined;
  const kept = rules.restored.length
    ? `These saved rules were missing from what you wrote and were kept: ${namedRules(rules.restored).join("; ")}. A rule leaves memory only when you list it ${HOW_TO_DROP}, and a preference only when the reason gives, in double quotes, the words of the person who changed it. If something you wrote replaces or contradicts one of them, memory now holds both: save again with the old one listed. Otherwise leave it at that.`
    : undefined;
  const dropped: SokoBotDroppedRule[] = rules.dropped;
  // A model has listed a rule there while its reason said the rule stays.
  const gone = dropped.length
    ? `Removed from memory, as you listed under "## ${SOKO_BOT_DROPPED_HEADING}": ${dropped.map(({ rule }) => `"${withoutSokoBotRuleEvidence(rule)}"`).join("; ")}. If one of these should have stayed, save again with it written in its section.`
    : undefined;
  const notes = [note, kept, gone, both].filter(Boolean);
  return {
    ...head,
    ...(rules.restored.length ? { restored: rules.restored.length } : {}),
    ...(dropped.length ? { dropped } : {}),
    ...(notes.length ? { note: notes.join(" ") } : {}),
    markdown,
  };
}

function sameMemory(stored: string, markdown: string): boolean {
  try {
    return renderSokoBotMemory(parseSokoBotMemory(stored)) === markdown;
  } catch {
    return false;
  }
}

export async function updateMemory(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  rawInput: unknown,
  toolCallId: string,
  now: () => Date = () => new Date(),
) {
  const input = memoryUpdateInputSchema.parse(rawInput);
  let memory: SokoBotMemory;
  try {
    // Whether "## Dropped" is a heading this bot may write is known only
    // once its version is read, inside the transaction.
    memory = parseSokoBotMemory(input.markdown, {
      secretHandling: "reject",
      unknownSections: "reject",
      drops: true,
    });
  } catch (error) {
    throw new SokoBotRuntimeValidationError(
      error instanceof Error ? error.message : "Soko Bot memory is invalid",
    );
  }
  let notKept = sokoBotMemoryNotKept(input.markdown);
  return serializableTransaction(async (tx) => {
    await runtime.requireMutationAuthority(
      tx,
      authorized,
      false,
      "update_memory",
    );
    await requireWholeMemorySeen(tx, authorized.turn.id);
    const bot = await tx.sokoBot.findUniqueOrThrow({
      where: { id: authorized.turn.sokoBotId },
      select: { memoryVersion: true, versionId: true, ingestTimezone: true },
    });
    if (bot.memoryVersion !== authorized.grant.memoryVersion) {
      const latestRevision =
        bot.memoryVersion > authorized.grant.memoryVersion
          ? await tx.sokoBotMemoryRevision.findUnique({
              where: {
                sokoBotId_version: {
                  sokoBotId: authorized.turn.sokoBotId,
                  version: bot.memoryVersion,
                },
              },
              select: { sourceTurnId: true },
            })
          : null;
      if (latestRevision?.sourceTurnId !== authorized.turn.id) {
        throw new SokoBotRuntimeConflictError("Memory changed during turn");
      }
    }
    const stored = await tx.sokoBotMemoryRevision.findUnique({
      where: {
        sokoBotId_version: {
          sokoBotId: authorized.turn.sokoBotId,
          version: bot.memoryVersion,
        },
      },
      select: {
        id: true,
        version: true,
        hash: true,
        markdown: true,
        source: true,
      },
    });
    const keepsEvidence = getSokoBotVersion(bot.versionId).dreamChecks === true;
    let markdown: string;
    let rules: KeptRules = { restored: [], dropped: [], stillWritten: [] };
    try {
      // To any other version "## Dropped" is an unknown heading, as before.
      if (!keepsEvidence)
        parseSokoBotMemory(input.markdown, {
          secretHandling: "reject",
          unknownSections: "reject",
        });
      else {
        memory = parseSokoBotMemory(input.markdown, {
          secretHandling: "reject",
          unknownSections: "reject",
          ruleMarks: true,
          drops: true,
        });
        notKept = sokoBotMemoryNotKept(input.markdown, { ruleMarks: true });
        const turn = await tx.sokoBotTurn.findUnique({
          where: { id: authorized.turn.id },
          select: {
            source: true,
            classifierVersion: true,
            classification: true,
          },
        });
        // Only a memory Core settled vouches for the evidence in it: a bot
        // new to this version, or one that wrote memory on another version
        // meanwhile, may hold brackets a chat talked it into.
        const settled =
          stored?.source === SOKO_BOT_SETTLED_MEMORY_SOURCE
            ? stored
            : await tx.sokoBotMemoryRevision.findFirst({
                where: {
                  sokoBotId: authorized.turn.sokoBotId,
                  source: SOKO_BOT_SETTLED_MEMORY_SOURCE,
                },
                orderBy: { version: "desc" },
                select: { markdown: true },
              });
        const before = stored
          ? parseSokoBotMemory(stored.markdown)
          : createEmptySokoBotMemory();
        const trusted = trustedSokoBotRules(
          before.decisions,
          settled ? parseSokoBotMemory(settled.markdown).decisions : null,
        );
        // A rewrite replaces everything, so a rule it left out unnamed stays.
        const kept = keepUnnamedSokoBotRules({
          stored: {
            decisions: trusted,
            preferences: before.preferences.map(withoutSokoBotRuleEvidence),
          },
          next: {
            decisions: memory.decisions,
            preferences: memory.preferences.map(withoutSokoBotRuleEvidence),
          },
          drops: sokoBotMemoryDrops(input.markdown),
        });
        rules = kept;
        requireRoomForKeptRules(kept);
        const undone = await rulesDroppedThisTurn(tx, authorized.turn.id);
        memory = {
          activeGoals: memory.activeGoals.map(withoutSokoBotRuleEvidence),
          preferences: kept.preferences,
          followUps: memory.followUps.map(withoutSokoBotRuleEvidence),
          blockers: memory.blockers.map(withoutSokoBotRuleEvidence),
          decisions: settleSokoBotRuleEvidence(
            [...trusted, ...undone],
            kept.decisions,
            {
              today: new Intl.DateTimeFormat("en-CA", {
                timeZone: bot.ingestTimezone,
              }).format(now()),
              dream: turn != null && storedSystemKey(turn) === "dreaming",
            },
          ),
        };
      }
      markdown = renderSokoBotMemory(memory);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Soko Bot memory is invalid";
      throw new SokoBotRuntimeValidationError(
        rules.restored.length && message.includes("byte limit")
          ? `${message}. ${keptRulesDoNotFit(rules.restored)}`
          : message,
      );
    }
    if (rules.restored.length || rules.dropped.length)
      tryUseLogger()?.set({
        sokoBotMemoryRules: {
          sokoBotId: authorized.turn.sokoBotId,
          turnId: authorized.turn.id,
          restored: rules.restored.length,
          dropped: rules.dropped.length,
        },
      });
    const hash = hashMemory(markdown);
    const current = stored && {
      id: stored.id,
      version: stored.version,
      hash,
      markdown,
    };
    // A rewrite that says what memory already says is no new revision: a
    // dream on a day with nothing to learn leaves the history as it was.
    if (
      stored &&
      current &&
      !notKept.length &&
      sameMemory(stored.markdown, markdown)
    ) {
      const result = withRuleNotes(
        {
          ...current,
          unchanged: true,
          note: "Your memory already says this: nothing was saved.",
        },
        rules,
      );
      await tx.sokoBotToolCall.update({
        where: {
          turnId_toolCallId: { turnId: authorized.turn.id, toolCallId },
        },
        data: {
          status: "COMPLETED",
          result: persistedToolResult(result),
          actorBotId: authorized.turn.sokoBotId,
          targetId: current.id,
          // Versions from before this path existed keep their receipt.
          disposition: keepsEvidence ? "ALREADY_SATISFIED" : "APPLIED",
          verification: "LOCAL_TRANSACTION",
          committedAt: new Date(),
        },
      });
      return result;
    }
    const version = bot.memoryVersion + 1;
    const revision = await tx.sokoBotMemoryRevision.create({
      data: {
        sokoBotId: authorized.turn.sokoBotId,
        sourceTurnId: authorized.turn.id,
        version,
        hash,
        markdown,
        source: keepsEvidence ? SOKO_BOT_SETTLED_MEMORY_SOURCE : "runtime",
      },
      select: { id: true, version: true, hash: true, markdown: true },
    });
    const result = withRuleNotes(
      notKept.length
        ? {
            ...revision,
            notKept,
            note: "Saved, but these did not fit: merge or shorten them and save again if they still matter.",
          }
        : revision,
      rules,
    );
    await tx.sokoBot.update({
      where: { id: authorized.turn.sokoBotId },
      data: { memoryVersion: version, memoryHash: hash },
    });
    await tx.sokoBotToolCall.update({
      where: {
        turnId_toolCallId: { turnId: authorized.turn.id, toolCallId },
      },
      data: {
        status: "COMPLETED",
        result: persistedToolResult(result),
        actorBotId: authorized.turn.sokoBotId,
        targetId: revision.id,
        disposition: "APPLIED",
        verification: "LOCAL_TRANSACTION",
        committedAt: new Date(),
      },
    });
    return result;
  }, "Memory changed during turn");
}
