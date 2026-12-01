import type { Context } from "hono";
import type { EnvVariables } from "@/lib/hono";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  type CompanyActor,
  resolveCompanyActor,
} from "@/services/company.service";

/** The caller on the Company tab, with what they may see and do. */
export function companyActor(c: Context<EnvVariables>): Promise<CompanyActor> {
  return resolveCompanyActor(
    c.var.authContext,
    requireWorkspaceContext(c.var.workspaceContext),
  );
}
