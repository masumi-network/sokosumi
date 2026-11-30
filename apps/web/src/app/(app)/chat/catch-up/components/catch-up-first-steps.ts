// Not a client module on purpose: only client components import it, and the
// roster read is a server action they may call.
import { queryOptions } from "@tanstack/react-query";
import { loadChatComposeRosterAction } from "@/app/chat/actions";
import { fetchSidebarRoomCollection } from "@/components/chat/fetch-sidebar-room-collection";
import { chatQueryKeys } from "@/queries/chat";

export interface FirstSteps {
  canCreateChannel: boolean;
  hasTeammates: boolean;
}

/**
 * First steps for a reader with no room in this workspace, or null when they
 * have one (or the rooms could not be read): then they are simply caught up.
 * The roster is a server action, so only a reader with no room asks for it.
 */
async function loadFirstSteps(): Promise<FirstSteps | null> {
  const page = await fetchSidebarRoomCollection("active");
  if (!page || page.rooms.length > 0) {
    return null;
  }
  const roster = await loadChatComposeRosterAction();
  if (!roster.ok) {
    return { canCreateChannel: false, hasTeammates: false };
  }
  const {
    hasOrganization,
    membersLoadFailed,
    people,
    peopleLoadFailed,
    currentUserId,
  } = roster.value;
  // A list that failed to load would open its dialog on an error, so its
  // action is not offered.
  return {
    // Channels belong to an organization, as in the sidebar.
    canCreateChannel: hasOrganization && !membersLoadFailed,
    hasTeammates:
      !peopleLoadFailed && people.some((person) => person.id !== currentUserId),
  };
}

/**
 * The first-steps read, shared by the overview (which starts it beside the
 * summary) and the empty view (which shows its answer).
 */
export function catchUpFirstStepsQuery(
  currentUserId: string,
  organizationId: string | null,
) {
  return queryOptions({
    // Per reader and workspace: rooms and channel rights differ by workspace.
    queryKey: chatQueryKeys.catchUpFirstSteps({
      userId: currentUserId,
      workspaceId: organizationId,
    }),
    queryFn: loadFirstSteps,
    // A room made or joined elsewhere ends the first visit: read again on
    // every return instead of trusting the app's one-minute freshness.
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
