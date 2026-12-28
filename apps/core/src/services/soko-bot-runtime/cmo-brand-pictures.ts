import {
  cmoManagesBrandPictures,
  manageBrandPicturesInputSchema,
} from "@sokosumi/soko-bot";
import {
  CmoBrandPictureError,
  clearCmoOwnerLogo,
  cmoBrandPictureChoices,
  removeCmoBrandPicture,
  saveCmoBrandPicture,
  setCmoOwnerLogo,
} from "@/services/cmo-brand-picture.service";
import { type Cuso, findCusoForBot } from "@/services/cmo-cuso.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { turnSeesThePlan } from "./cmo-reads";

const USED_FROM_NOW =
  "New posts and videos use it. Finished ones stay as they are.";

type BrandPictureContext = Pick<
  AuthorizedSokoBotRuntime,
  "askedByKind" | "guest"
> & {
  turn: Pick<
    AuthorizedSokoBotRuntime["turn"],
    "id" | "sokoBotId" | "versionId" | "source" | "chainDepth"
  >;
};

/**
 * Cuso's own Project, on a version with the tool. A change also needs a
 * person asking in this very chat: never a schedule, a background run or
 * another assistant.
 */
async function cusoForPictures(
  authorized: BrandPictureContext,
  change: boolean,
): Promise<Cuso> {
  const { turn } = authorized;
  if (!cmoManagesBrandPictures(await resolveSokoBotVersion(turn.versionId)))
    throw new SokoBotRuntimeAuthorizationError(
      "Brand pictures cannot be changed on this version.",
    );
  if (authorized.guest || !(await turnSeesThePlan(turn.id)))
    throw new SokoBotRuntimeAuthorizationError(
      "Only the brand's own team can see or change its pictures.",
    );
  if (
    change &&
    (turn.source !== "CHAT" ||
      turn.chainDepth > 0 ||
      authorized.askedByKind === "ASSISTANT")
  )
    throw new SokoBotRuntimeAuthorizationError(
      "Brand pictures and the logo change only when the owner asks in chat. Ask them.",
    );
  const cuso = await findCusoForBot(turn.sokoBotId);
  if (!cuso)
    throw new SokoBotRuntimeValidationError(
      "This bot has no marketing Project.",
    );
  return cuso;
}

export async function executeCmoBrandPicturesTool(
  input: ExecuteSokoBotToolInput,
  authorized: BrandPictureContext,
): Promise<Record<string, unknown>> {
  const request = manageBrandPicturesInputSchema.parse(input.input);
  const cuso = await cusoForPictures(authorized, request.action !== "list");
  try {
    switch (request.action) {
      case "list":
        return {
          action: "list",
          ...(await cmoBrandPictureChoices(cuso.projectId)),
        };
      case "save": {
        const saved = await saveCmoBrandPicture(cuso, request);
        return { action: "save", ...saved, note: USED_FROM_NOW };
      }
      case "remove": {
        const { fromOwner } = await removeCmoBrandPicture(cuso, request.fileId);
        return {
          action: "remove",
          fileId: request.fileId,
          note: fromOwner
            ? "New posts and videos no longer use it."
            : "New posts and videos no longer use it. It came from the website: if the site still shows it, it can come back when the site is read again.",
        };
      }
      case "set_logo": {
        const logo = await setCmoOwnerLogo(cuso, request.fileId);
        return {
          action: "set_logo",
          fileId: logo.fileId,
          note: [
            USED_FROM_NOW,
            ...(logo.solidBackground
              ? [
                  "The logo has a solid background, so it can show as a box on a picture. A PNG with a transparent background looks better.",
                ]
              : []),
            ...(logo.lightOnly && !logo.otherKept
              ? [
                  "It is a white logo, so it is used on dark backgrounds only. Ask for a dark version for light ones.",
                ]
              : []),
            ...(logo.otherKept
              ? [
                  `The logo the owner gave before for ${logo.lightOnly ? "light" : "dark"} backgrounds stays in use there. If it is out of date, use clear_logo, then set this one again.`,
                ]
              : []),
          ].join(" "),
        };
      }
      case "clear_logo":
        return {
          action: "clear_logo",
          cleared: await clearCmoOwnerLogo(cuso),
        };
    }
  } catch (error) {
    if (error instanceof CmoBrandPictureError)
      throw new SokoBotRuntimeValidationError(error.message);
    throw error;
  }
}
