import type { Context } from "hono";

import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { forbidden } from "@/helpers/error";
import type { EnvVariables } from "@/lib/hono";
import { isSharedSokoBotAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import type { EmailAutomationCreator } from "@/services/email-templates.service";
import type { NewsletterScope } from "@/services/newsletter.service";

/**
 * Authorizes project-scoped email automation access for users, coworkers, and
 * project-scoped shared Soko Bots across any Sokosumi workspace.
 */
export async function emailAutomationScope(
  c: Context<EnvVariables>,
  projectId: string,
): Promise<NewsletterScope> {
  const auth = c.var.authContext;
  if (isSharedSokoBotAuthContext(auth)) {
    if (auth.scope === "project" && auth.projectId !== projectId) {
      throw forbidden("Email automation is outside the Soko Bot's project");
    }
    return { projectId, workspaceId: auth.workspaceId };
  }
  await requireAuthorizedUserContext(auth);
  const { workspaceId } = requireWorkspaceContext(c.var.workspaceContext);
  return { projectId, workspaceId };
}

export function emailAutomationCreator(
  c: Context<EnvVariables>,
): EmailAutomationCreator {
  const auth = c.var.authContext;
  if (auth.actor === "sokoBot") {
    return { creatorSokoBotId: auth.sokoBotId };
  }
  if (auth.actor === "coworker") {
    return {
      creatorCoworkerId: auth.coworkerId,
    };
  }
  return { creatorUserId: auth.userId };
}
