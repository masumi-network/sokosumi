import "server-only";

import { type Company, getCompany } from "@sokosumi/core-client";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";

/** The Company tab, or null in a personal workspace, which has none. */
export async function readCompany(): Promise<Company | null> {
  const { data, response } = await getCompany({
    client: await createCoreGeneratedClient(),
  });
  if (response?.status === 404 || !data) return null;
  return data.data;
}
