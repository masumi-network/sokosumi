import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountPostArchiveChatRoom from "./[id]/archive/post.js";
import mountDeleteChatRoomCoworker from "./[id]/coworkers/[coworkerId]/delete.js";
import mountDeleteChatRoom from "./[id]/delete.js";
import mountPostChatRoomFile from "./[id]/files/post.js";
import mountPostChatRoomFileUploadUrl from "./[id]/files/upload-url.js";
import mountGetChatRoom from "./[id]/get.js";
import mountDeleteChatRoomInvitation from "./[id]/invitations/[invitationId]/delete.js";
import mountGetChatRoomInvitations from "./[id]/invitations/get.js";
import mountPostChatRoomInvitation from "./[id]/invitations/post.js";
import mountDeleteChatRoomGuestInviteLink from "./[id]/invite-links/[token]/delete.js";
import mountGetChatRoomGuestInviteLinks from "./[id]/invite-links/get.js";
import mountPostChatRoomGuestInviteLink from "./[id]/invite-links/post.js";
import mountDeleteChatRoomMember from "./[id]/members/[userId]/delete.js";
import mountDeleteChatRoomSelfMembership from "./[id]/members/me/delete.js";
import mountPostChatRoomSelfMembership from "./[id]/members/me/post.js";
import mountPostChatRoomMembers from "./[id]/members/post.js";
import mountGetChatRoomMessageResultsBatch from "./[id]/message-results/get.js";
import mountDeleteChatRoomMessage from "./[id]/messages/[messageId]/delete.js";
import mountGetChatRoomMessage from "./[id]/messages/[messageId]/get.js";
import mountRetryChatRoomMention from "./[id]/messages/[messageId]/mentions/[mentionId]/retry/post.js";
import mountPatchChatRoomMessage from "./[id]/messages/[messageId]/patch.js";
import mountUnpinChatRoomMessage from "./[id]/messages/[messageId]/pin/delete.js";
import mountPinChatRoomMessage from "./[id]/messages/[messageId]/pin/post.js";
import mountDeleteChatRoomMessageReaction from "./[id]/messages/[messageId]/reactions/[emoji]/delete.js";
import mountPutChatRoomMessageReaction from "./[id]/messages/[messageId]/reactions/[emoji]/put.js";
import mountGetChatRoomMessageResults from "./[id]/messages/[messageId]/results/get.js";
import mountSendChatRoomMessageToSelf from "./[id]/messages/[messageId]/send-to-self/post.js";
import mountRemoveChatRoomMessageUnfurl from "./[id]/messages/[messageId]/unfurls/remove/post.js";
import mountGetChatRoomMessages from "./[id]/messages/get.js";
import mountPostChatRoomMessage from "./[id]/messages/post.js";
import mountDeleteChatRoomMute from "./[id]/mute/delete.js";
import mountPostChatRoomMute from "./[id]/mute/post.js";
import mountPatchChatRoom from "./[id]/patch.js";
import mountGetChatRoomPinnedMessages from "./[id]/pinned-messages/get.js";
import mountPostChatRoomRead from "./[id]/read/post.js";
import mountPostRestoreChatRoom from "./[id]/restore/post.js";
import mountDeleteChatRoomSokoBot from "./[id]/soko-bots/[sokoBotId]/delete.js";
import mountDeleteChatRoomStar from "./[id]/star/delete.js";
import mountPostChatRoomStar from "./[id]/star/post.js";
import mountRoomStream from "./[id]/stream/index.js";
import mountGetChatRoomThread from "./[id]/threads/[parentMessageId]/get.js";
import mountGetChatRoomThreadMessages from "./[id]/threads/[parentMessageId]/messages/get.js";
import mountDeleteChatRoomThreadMute from "./[id]/threads/[parentMessageId]/mute/delete.js";
import mountPostChatRoomThreadMute from "./[id]/threads/[parentMessageId]/mute/post.js";
import mountPostChatRoomThreadRead from "./[id]/threads/[parentMessageId]/read/post.js";
import mountGetChatRoomThreads from "./[id]/threads/get.js";
import mountPostChatRoomThreadsRead from "./[id]/threads/read/post.js";
import mountGetChatRoomThreadsUnreadCount from "./[id]/threads/unread-count/get.js";
import mountPostChatRoomUnread from "./[id]/unread/post.js";
import mountGetChannelSlugAvailability from "./channel-slug-availability/get.js";
import mountDiscoverableChatRooms from "./discoverable/get.js";
import mountGetElsewhereChatRooms from "./elsewhere/get.js";
import mountGetChatRooms from "./get.js";
import mountPostChatRoom from "./post.js";
import mountPutStarredChatRooms from "./starred/put.js";

const app = new OpenAPIHonoWithAuth({
  coworkerRouteGroup: "chats",
});

mountGetChatRooms(app);
mountPostChatRoom(app);
// Static `/discoverable`, `/elsewhere`, `/channel-slug-availability` and `/starred` before `/{id}`.
mountDiscoverableChatRooms(app);
mountGetElsewhereChatRooms(app);
mountGetChannelSlugAvailability(app);
mountPutStarredChatRooms(app);
// Static `stream` segment under `/{id}` — mount before generic `/{id}` if needed.
mountRoomStream(app);
mountGetChatRoomPinnedMessages(app);
mountGetChatRoom(app);
mountPatchChatRoom(app);
mountPostArchiveChatRoom(app);
mountPostRestoreChatRoom(app);
mountDeleteChatRoom(app);
// Room invitations under `/{id}/invitations` (host create/list/revoke).
mountPostChatRoomInvitation(app);
mountGetChatRoomInvitations(app);
mountDeleteChatRoomInvitation(app);
// Shareable guest invite links under `/{id}/invite-links` (host create/list/revoke).
mountPostChatRoomGuestInviteLink(app);
mountGetChatRoomGuestInviteLinks(app);
mountDeleteChatRoomGuestInviteLink(app);
// Static `members/me` before `members/{userId}`.
mountPostChatRoomSelfMembership(app);
mountDeleteChatRoomSelfMembership(app);
mountDeleteChatRoomMember(app);
mountPostChatRoomMembers(app);
mountDeleteChatRoomCoworker(app);
mountDeleteChatRoomSokoBot(app);
mountPostChatRoomRead(app);
mountPostChatRoomUnread(app);
// Static `/threads/unread-count` and `/threads/read` before
// `/threads/{parentMessageId}`.
mountGetChatRoomThreads(app);
mountGetChatRoomThreadsUnreadCount(app);
mountPostChatRoomThreadsRead(app);
mountGetChatRoomThread(app);
mountGetChatRoomThreadMessages(app);
mountPostChatRoomThreadRead(app);
mountPostChatRoomThreadMute(app);
mountDeleteChatRoomThreadMute(app);
mountPostChatRoomStar(app);
mountDeleteChatRoomStar(app);
mountPostChatRoomMute(app);
mountDeleteChatRoomMute(app);
mountGetChatRoomMessages(app);
mountGetChatRoomMessage(app);
mountGetChatRoomMessageResults(app);
mountGetChatRoomMessageResultsBatch(app);
mountPostChatRoomMessage(app);
mountDeleteChatRoomMessage(app);
mountPatchChatRoomMessage(app);
mountPutChatRoomMessageReaction(app);
mountDeleteChatRoomMessageReaction(app);
mountPinChatRoomMessage(app);
mountUnpinChatRoomMessage(app);
mountSendChatRoomMessageToSelf(app);
mountRemoveChatRoomMessageUnfurl(app);
mountRetryChatRoomMention(app);
mountPostChatRoomFile(app);
mountPostChatRoomFileUploadUrl(app);

export default app;
