import { getSession } from "@/lib/auth/auth.server";
import { sokoBotService } from "@/lib/services/soko-bot.service";

import { ConnectionsList } from "./connections-list.client";

export async function ConnectionsPage() {
  const session = await getSession();

  if (!session?.user) {
    return null;
  }

  const connections = await sokoBotService.listConnections().catch(() => null);

  return <ConnectionsList initial={connections} />;
}
