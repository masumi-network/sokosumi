import type { ChatRoomMessage } from "@sokosumi/core-client";
import type { SetStateAction } from "react";
import type { TranscriptBoundaryStatus } from "@/app/chat/components/transcript-boundary-row";
import {
  mergeRoomMessages,
  updateLoadedRoomMessage,
} from "./merge-room-messages";
import { isOutboundLocalMessage } from "./outbound-room-message";

interface RoomThreadState {
  parent: ChatRoomMessage | null;
  replies: ChatRoomMessage[];
  olderNextCursor: string | null;
  olderLoadStatus: TranscriptBoundaryStatus;
  // Explicit flag (not useTransition): open must paint loading before any
  // await. mark-read used to run first with replies=[] + isLoading false →
  // "No replies yet" blink. Generation invalidates in-flight opens/closes.
  isLoading: boolean;
  openedFromList: boolean;
}

interface ThreadPage {
  messages: ChatRoomMessage[];
  nextCursor: string | null;
}

type RoomThreadAction =
  | { type: "open"; parent: ChatRoomMessage; source: "message" | "list" }
  | { type: "close" }
  | { type: "finishOpen" }
  | { type: "loadOlder" }
  | { type: "failOlder" }
  | { type: "mergePage"; page: ThreadPage }
  | { type: "replaceWindow"; page: ThreadPage }
  | { type: "refreshReplies"; messages: ChatRoomMessage[] }
  | {
      type: "refreshAfterStream";
      parentId: string;
      roomMessages: ChatRoomMessage[];
      replies: ChatRoomMessage[];
    }
  | { type: "updateReplies"; update: SetStateAction<ChatRoomMessage[]> }
  | { type: "updateParent"; update: SetStateAction<ChatRoomMessage | null> }
  /** A realtime change to one row: the parent, and a loaded reply when `inReplies`. */
  | {
      type: "updateRow";
      messageId: string;
      update: (message: ChatRoomMessage) => ChatRoomMessage;
      inReplies: boolean;
    };

export const CLOSED_ROOM_THREAD: RoomThreadState = {
  parent: null,
  replies: [],
  olderNextCursor: null,
  olderLoadStatus: "idle",
  isLoading: false,
  openedFromList: false,
};

export function roomThreadReducer(
  state: RoomThreadState,
  action: RoomThreadAction,
): RoomThreadState {
  switch (action.type) {
    case "open":
      return {
        ...CLOSED_ROOM_THREAD,
        parent: action.parent,
        isLoading: true,
        openedFromList: action.source === "list",
      };
    case "close":
      return CLOSED_ROOM_THREAD;
    case "finishOpen":
      return { ...state, isLoading: false };
    case "loadOlder":
      return { ...state, olderLoadStatus: "loading" };
    case "failOlder":
      return { ...state, olderLoadStatus: "failed" };
    case "mergePage":
      return {
        ...state,
        replies: mergeRoomMessages(state.replies, action.page.messages),
        olderNextCursor: action.page.nextCursor,
        olderLoadStatus: "idle",
      };
    case "replaceWindow": {
      // Keep pending and failed local replies: a send from a historical
      // window, or a jump while a reply is in flight, replaces the list the
      // reply's row lives in. The page confirms an echoed one by turn id.
      const local = state.replies.filter(isOutboundLocalMessage);
      return {
        ...state,
        replies:
          local.length > 0
            ? mergeRoomMessages(local, action.page.messages)
            : action.page.messages,
        olderNextCursor: action.page.nextCursor,
        olderLoadStatus: "idle",
      };
    }
    case "refreshReplies":
      return {
        ...state,
        replies: mergeRoomMessages(state.replies, action.messages),
      };
    case "refreshAfterStream":
      return {
        ...state,
        replies: mergeRoomMessages(state.replies, action.replies),
        parent:
          action.roomMessages.find(
            (message) => message.id === (state.parent?.id ?? action.parentId),
          ) ?? state.parent,
      };
    case "updateReplies": {
      const replies =
        typeof action.update === "function"
          ? action.update(state.replies)
          : action.update;
      return replies === state.replies ? state : { ...state, replies };
    }
    case "updateParent": {
      const parent =
        typeof action.update === "function"
          ? action.update(state.parent)
          : action.update;
      return parent === state.parent ? state : { ...state, parent };
    }
    case "updateRow": {
      const { messageId, update } = action;
      const parent =
        state.parent?.id === messageId ? update(state.parent) : state.parent;
      const replies = action.inReplies
        ? updateLoadedRoomMessage(state.replies, messageId, update)
        : state.replies;
      return parent === state.parent && replies === state.replies
        ? state
        : { ...state, parent, replies };
    }
  }
}
