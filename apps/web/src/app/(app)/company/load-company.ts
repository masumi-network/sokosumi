import "server-only";

import type { Company } from "@sokosumi/core-client";
import type { Session } from "@sokosumi/utils";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getSession } from "@/lib/auth/auth.server";
import { readCompany } from "@/lib/services/company.server";

/**
 * The Company read every Company page starts from. `company` is null in a
 * personal workspace, which has none; the page then says where it lives.
 */
export async function loadCompanyPage(): Promise<{
  session: Session;
  company: Company | null;
}> {
  await connection();
  const session = await getSession();
  if (!session) return notFound();
  return { session, company: await readCompany() };
}
