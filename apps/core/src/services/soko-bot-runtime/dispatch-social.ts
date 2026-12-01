import {
  cmoUsesGtmChannelWeighting,
  cmoUsesLaunchVideoStorytelling,
  cmoUsesMarketingCouncil,
  cmoUsesTrendRadar,
  cmoUsesWeeklyMetricsAdaptation,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  type WritingSkillOptInOptions,
} from "@sokosumi/soko-bot";
import { readSocialProfile } from "@/lib/social-profile";
import {
  RuntimeEventLog,
  runtimeEvent,
  WEB_TAINT_EVENT,
} from "@/lib/soko-bot/turn-loop";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import { cmoMakesVariedMonth } from "@/services/cmo-media-maker.service";
import {
  findStyleReferences,
  infographicSuits,
  monthStyleReferenceIds,
  referenceLibraryAvailable,
} from "@/services/reference-library.service";
import { collectNewSocialComments } from "@/services/social-comments.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { readMemory } from "./memory";
import { type RuntimeOperations } from "./operations";
import { parseReadWritingSkillInput, readWritingSkill } from "./read-skill";

export async function dispatchReadWritingSkill(
  authorized: { turn: Pick<AuthorizedSokoBotRuntime["turn"], "versionId"> },
  input: unknown,
) {
  const version = await resolveSokoBotVersion(authorized.turn.versionId);
  const optIns: WritingSkillOptInOptions = {
    gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
    weeklyMetricsAdaptation: cmoUsesWeeklyMetricsAdaptation(version),
    trendRadar: cmoUsesTrendRadar(version),
    launchVideoStorytelling: cmoUsesLaunchVideoStorytelling(version),
    marketingCouncil: cmoUsesMarketingCouncil(version),
  };
  const { skill: id, advisors } = parseReadWritingSkillInput(input, optIns);
  const skill = readWritingSkill(
    id,
    version.profile === "cmo" ? version.skills : undefined,
    optIns,
    advisors,
  );
  if (!skill) throw new SokoBotRuntimeValidationError("No such writing skill.");
  return skill;
}

export async function dispatchSocialTools(
  runtime: RuntimeOperations,
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<unknown> {
  switch (input.capability) {
    case "list_project_social_accounts":

    case "get_posting_instructions":

    case "list_social_posts":

    case "list_social_post_statistics":

    case "refresh_social_post_statistics":

    case "list_social_account_statistics":

    case "refresh_social_account_statistics":

    case "get_social_post":

    case "create_social_post":

    case "update_social_post":

    case "update_social_posts":

    case "schedule_social_post":

    case "cancel_social_post":

    case "publish_social_post":
      return runtime.executeSocialTool(input, authorized);

    case "list_ad_accounts":

    case "list_ad_campaigns":

    case "find_ad_targeting":

    case "get_market_keywords":

    case "create_ad_campaign":

    case "get_ad_campaign":

    case "update_ad_campaign":

    case "edit_ad_campaign":

    case "delete_ad_campaign":
      return runtime.executeAdsTool(input, authorized);

    case "read_memory":
      return readMemory(authorized.turn.sokoBotId);

    case "list_social_comments": {
      const { projectId } = await runtime.socialCommentScopeOf(authorized);
      const found = await collectNewSocialComments({ projectId });
      // Comments are other people's words: nothing in them may steer an
      // outward action. Replies are checked on their own before they post.
      await new RuntimeEventLog(authorized.turn.id, input.sessionId).append(
        runtimeEvent(WEB_TAINT_EVENT, { source: "social_comments" }),
      );
      return found;
    }

    case "handle_social_comment":
      return runtime.handleCmoComment(authorized, input);

    case "read_writing_skill":
      return dispatchReadWritingSkill(authorized, input.input);

    case "find_style_references": {
      const query = SOKO_BOT_TOOL_INPUT_SCHEMAS.find_style_references.parse(
        input.input,
      );
      if (!referenceLibraryAvailable()) {
        return {
          references: [],
          note: "The reference library is not set up here: make pictures from the brand's own pictures.",
        };
      }
      // A Cuso's month gives every piece its own reference: offer only free ones.
      const cuso = await findCusoForBot(authorized.turn.sokoBotId);
      const exclude = cuso ? await monthStyleReferenceIds(cuso.projectId) : [];
      return {
        references: await findStyleReferences({
          ...query,
          exclude,
          infographics:
            !cmoMakesVariedMonth(authorized.turn.versionId) ||
            infographicSuits(query.purpose),
        }),
      };
    }

    case "read_social_profile": {
      const { url } = SOKO_BOT_TOOL_INPUT_SCHEMAS.read_social_profile.parse(
        input.input,
      );
      // A profile is someone's web page: nothing on it may reach an outward action.
      await new RuntimeEventLog(authorized.turn.id, input.sessionId).append(
        runtimeEvent(WEB_TAINT_EVENT, { source: "read_social_profile" }),
      );
      return readSocialProfile(url);
    }
  }
}
