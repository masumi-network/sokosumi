import type { ChatPerson } from "@sokosumi/core-client";
import type { createCoreClient } from "@/lib/clients/core.shared";

/** Everyone the user may start a Personal Direct with, in any workspace. */
export async function listAllChatPeople(
  client: Pick<ReturnType<typeof createCoreClient>, "listChatPeople">,
): Promise<ChatPerson[]> {
  const people: ChatPerson[] = [];
  let cursor: string | undefined;
  do {
    const response = await client.listChatPeople({ cursor, limit: 100 });
    people.push(...response.data);
    cursor = response.meta?.pagination?.nextCursor ?? undefined;
  } while (cursor);
  return people;
}
