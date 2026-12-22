import {
  cmoPausesProduction,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "@sokosumi/soko-bot";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import {
  pauseCmoProduction,
  readCmoProductionPause,
  resumeCmoProduction,
} from "@/services/cmo-production-pause.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { turnSeesThePlan } from "./cmo-reads";

type ProductionPauseContext = Pick<
  AuthorizedSokoBotRuntime,
  "askedByKind" | "guest"
> & {
  turn: Pick<
    AuthorizedSokoBotRuntime["turn"],
    "id" | "sokoBotId" | "versionId" | "source" | "chainDepth"
  >;
};

const STILL_HAPPENS =
  "Posts already scheduled still go out, and the owner can still approve or change them.";

/**
 * Pauses, resumes or reads the month's production. A pause or resume needs
 * the owner asking in this very chat: never a schedule, a background run or
 * another assistant. The answer says only what Core did.
 */
export async function executeCmoProductionPauseTool(
  input: ExecuteSokoBotToolInput,
  authorized: ProductionPauseContext,
): Promise<Record<string, unknown>> {
  const { action } = SOKO_BOT_TOOL_INPUT_SCHEMAS.pause_production.parse(
    input.input,
  );
  const { turn } = authorized;
  // Resume and status work on every version, so a Cuso moved back is never stuck.
  if (
    action === "pause" &&
    !cmoPausesProduction(await resolveSokoBotVersion(turn.versionId))
  )
    throw new SokoBotRuntimeAuthorizationError(
      "The month cannot be paused on this version.",
    );
  if (authorized.guest || !(await turnSeesThePlan(turn.id)))
    throw new SokoBotRuntimeAuthorizationError(
      "Only the brand's own team can pause or resume its month.",
    );
  if (
    action !== "status" &&
    (turn.source !== "CHAT" ||
      turn.chainDepth > 0 ||
      authorized.askedByKind === "ASSISTANT")
  )
    throw new SokoBotRuntimeAuthorizationError(
      "The month is paused or resumed only when the owner asks in chat. Ask them.",
    );
  const cuso = await findCusoForBot(turn.sokoBotId);
  if (!cuso)
    throw new SokoBotRuntimeValidationError(
      "This bot has no marketing Project.",
    );
  switch (action) {
    case "status": {
      const pause = await readCmoProductionPause(cuso.projectId);
      return {
        action,
        ...pause,
        note: pause.paused
          ? `No new pieces are being made until the owner says to go on. ${STILL_HAPPENS}`
          : "The month's pieces are being made as planned.",
      };
    }
    case "pause": {
      const pause = await pauseCmoProduction(cuso);
      return {
        action,
        ...pause,
        note: [
          pause.alreadyPaused
            ? "The month was already paused."
            : "The month is paused.",
          pause.stoppedRuns > 0
            ? "The run making pieces was stopped."
            : "No run was making pieces.",
          pause.stoppedMedia > 0 &&
            `${pause.stoppedMedia === 1 ? "1 picture or video being made was" : `${pause.stoppedMedia} pictures or videos being made were`} asked to stop. One the provider already finished is kept; a stopped one costs nothing.`,
          "No new pieces are written until the owner says to go on.",
          STILL_HAPPENS,
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
    case "resume": {
      const resumed = await resumeCmoProduction(cuso);
      return {
        action,
        ...resumed,
        note: resumed.wasPaused
          ? "The month is no longer paused. The missing pieces are made again, starting within about ten minutes."
          : "The month was not paused; nothing changed.",
      };
    }
  }
}
