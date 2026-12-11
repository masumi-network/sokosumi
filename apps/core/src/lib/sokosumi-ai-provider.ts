import { createSokosumi } from "@sokosumi/ai-provider";

export function getSokosumiProvider(): ReturnType<typeof createSokosumi> {
  return createSokosumi();
}
