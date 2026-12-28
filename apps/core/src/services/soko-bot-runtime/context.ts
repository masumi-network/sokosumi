import {
  composeSystemPrompt,
  composeTurnPreamble,
  type SokoBotVersion,
  splitSkillsForTurn,
} from "@sokosumi/soko-bot";
import { loadSokoBotPersona } from "@/helpers/soko-bot-owner";
import prisma from "@/lib/db/prisma";
import { PRESET_VERSION } from "@/lib/soko-bot/classifier";
import { guestContextPacket } from "@/lib/soko-bot/context-packet";
import { ONBOARDING_TURN_PREFIX } from "@/services/cmo-cuso.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type RuntimeAuthorizationInput,
  SokoBotRuntimeAuthorizationError,
} from "../soko-bot-runtime.service";
import { type RuntimeOperations } from "./operations";

function packetAskedByKind(packet: unknown): string | null {
  if (!packet || typeof packet !== "object" || Array.isArray(packet)) {
    return null;
  }
  const trigger = (packet as Record<string, unknown>).trigger;
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
    return null;
  }
  const askedBy = (trigger as Record<string, unknown>).askedBy;
  if (!askedBy || typeof askedBy !== "object" || Array.isArray(askedBy)) {
    return null;
  }
  const kind = (askedBy as Record<string, unknown>).kind;
  return typeof kind === "string" ? kind : null;
}

/**
 * R11-A (`version.cmoRouting`): decides whether model-visible context should
 * omit `trigger.route: "CLARIFY"` on a human-typed Cuso chat turn.
 *
 * Fail-closed: only authenticated human (`OWNER` or `TEAMMATE`) foreground
 * non-preset `CHAT` turns on `profile: "cmo"` versions with `cmoRouting: true`
 * qualify. Schedules, events, ingests, preset routes, background children, and
 * bot-to-bot (`ASSISTANT` / `chainDepth > 0`) turns keep `trigger.route` intact,
 * and `askedBy` / teammate authority is never altered.
 */
export function shouldHideCmoClarifyRoute(input: {
  version: Pick<SokoBotVersion, "profile" | "cmoRouting">;
  turn: {
    source: string | null;
    parentTurnId?: string | null;
    chainDepth?: number | null;
    classifierVersion?: string | null;
  } | null;
  authorizedAskedByKind?: string | null;
  packetAskedByKind?: string | null;
}): boolean {
  if (input.version.profile !== "cmo" || input.version.cmoRouting !== true) {
    return false;
  }
  if (!input.turn) return false;
  if (input.turn.source !== "CHAT") return false;
  if (input.turn.parentTurnId != null) return false;
  if ((input.turn.chainDepth ?? 0) !== 0) return false;
  if (input.turn.classifierVersion === PRESET_VERSION) return false;
  if (
    input.authorizedAskedByKind === "ASSISTANT" ||
    input.packetAskedByKind === "ASSISTANT"
  ) {
    return false;
  }
  const effectiveAskedBy =
    input.authorizedAskedByKind ?? input.packetAskedByKind ?? null;
  return effectiveAskedBy === "OWNER" || effectiveAskedBy === "TEAMMATE";
}

/**
 * Projects a stored context packet for the model without mutating the stored
 * `SokoBotContextSnapshot` or `SokoBotTurn.route` telemetry: strips
 * `trigger.route` (along with `confidence` and `unsureRoute`) when `route` is
 * `"CLARIFY"`, leaving `source`, `requestedOutcome`, `hints`, and `askedBy`
 * untouched.
 */
export function withoutClarifyTriggerRoute<T>(packet: T): T {
  if (!packet || typeof packet !== "object" || Array.isArray(packet)) {
    return packet;
  }
  const record = packet as Record<string, unknown>;
  const trigger = record.trigger;
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
    return packet;
  }
  const triggerRecord = trigger as Record<string, unknown>;
  if (triggerRecord.route !== "CLARIFY") {
    return packet;
  }
  const {
    route: _route,
    confidence: _confidence,
    unsureRoute: _unsureRoute,
    ...restTrigger
  } = triggerRecord;
  return {
    ...record,
    trigger: restTrigger,
  } as T;
}

/** Owner-installed skills, advertised by Eve as load-on-demand skills. */
export async function getInstalledSkills(
  runtime: RuntimeOperations,
  input: RuntimeAuthorizationInput,
) {
  const authorized = await runtime.authorize(input);
  const skills = await prisma.sokoBotInstalledSkill.findMany({
    where: { sokoBotId: authorized.turn.sokoBotId },
    orderBy: { createdAt: "asc" },
    select: { name: true, description: true, markdown: true },
  });
  return { skills };
}

/**
 * What a turn is, for the skills it preloads: a Cuso turn's kind from the
 * context organizer, a Soko Bot turn's route and where it came from, and
 * `email` for a message that was emailed.
 */
export function skillOccasions(
  turn: {
    clientTurnId: string | null;
    source: string;
    route: string | null;
  },
  packet: unknown,
): string[] {
  const fields = packet as {
    workspace?: { marketing?: { organizer?: { kind?: string } } | null };
    trigger?: { channel?: string };
  } | null;
  const kind = fields?.workspace?.marketing?.organizer?.kind;
  const occasions = kind
    ? turn.clientTurnId?.startsWith(ONBOARDING_TURN_PREFIX)
      ? [kind, "onboarding"]
      : [kind]
    : [
        ...(turn.route ? [turn.route] : []),
        ...(turn.source === "INGEST" ? ["mail"] : []),
        ...(turn.source === "SCHEDULE" ? ["schedule"] : []),
      ];
  // The answer to an emailed message goes back as an email (ADR 0093).
  const emailed =
    fields?.trigger?.channel === "email" ? [...occasions, "email"] : occasions;
  // Emailed messages are chat turns; an EVENT turn on the email channel is
  // Core's recovery email turn, which writes one email to the founder.
  return turn.source === "EVENT" && fields?.trigger?.channel === "email"
    ? [...emailed, "recovery"]
    : emailed;
}

export async function getContext(
  runtime: RuntimeOperations,
  input: RuntimeAuthorizationInput,
) {
  const authorized = await runtime.authorize(input);
  const snapshot = await prisma.sokoBotContextSnapshot.findFirst({
    where: {
      id: authorized.grant.contextSnapshotId,
      turnId: authorized.turn.id,
    },
    select: {
      packet: true,
      hash: true,
      schemaVersion: true,
      generatedAt: true,
    },
  });
  if (!snapshot) {
    throw new SokoBotRuntimeAuthorizationError(
      "Context snapshot is unavailable",
    );
  }
  const version = await resolveSokoBotVersion(authorized.turn.versionId);
  const persona = await loadSokoBotPersona(authorized.turn.sokoBotId);
  // A cmo-v20 production run leaves out the skills it never uses; a version
  // that loads skills on demand preloads those its kind of turn needs.
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: {
      clientTurnId: true,
      source: true,
      route: true,
      parentTurnId: true,
      chainDepth: true,
      classifierVersion: true,
    },
  });
  const hideClarifyRoute = shouldHideCmoClarifyRoute({
    version,
    turn: turn
      ? {
          source: turn.source,
          parentTurnId:
            turn.parentTurnId ?? authorized.turn.parentTurnId ?? null,
          chainDepth: turn.chainDepth ?? authorized.turn.chainDepth ?? 0,
          classifierVersion: turn.classifierVersion ?? null,
        }
      : null,
    authorizedAskedByKind: authorized.askedByKind ?? null,
    packetAskedByKind: packetAskedByKind(snapshot.packet),
  });
  // A guest turn reads a guest packet, also one stored before guest packets.
  const storedPacket = authorized.guest
    ? guestContextPacket(snapshot.packet)
    : snapshot.packet;
  const visiblePacket = hideClarifyRoute
    ? withoutClarifyTriggerRoute(storedPacket)
    : storedPacket;
  const occasions = turn
    ? skillOccasions(
        hideClarifyRoute && turn.route === "CLARIFY"
          ? { ...turn, route: null }
          : turn,
        visiblePacket,
      )
    : [];
  const promptTurn = { clientTurnId: turn?.clientTurnId ?? null, occasions };
  return {
    ...snapshot,
    packet: visiblePacket,
    version: {
      id: version.id,
      name: version.name,
      model: version.model,
      systemPrompt: composeSystemPrompt(version, persona, promptTurn),
      skills: [...version.skills],
      ...(version.skillsOnDemand
        ? {
            turnPreamble: composeTurnPreamble(version, persona, promptTurn),
            skillOccasions: occasions,
            preloadedSkills: splitSkillsForTurn(version, occasions).preloaded,
          }
        : {}),
    },
  };
}
