"use client";

import type {
  ChatRoomCoworkerParticipant,
  ChatRoomSokoBotParticipant,
} from "@sokosumi/core-client";
import type { ChannelLinkTarget } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import {
  type ComponentProps,
  type MutableRefObject,
  type ReactNode,
  useMemo,
  useRef,
} from "react";
import type { Components, ExtraProps } from "react-markdown";
import { ContactMentionScope } from "@/components/contact-mention-card";
import Markdown from "@/components/markdown";

import { ChatParticipantHoverCard } from "./chat-participant-hover-card";
import { participantDirectKey } from "./open-direct-with-participant";
import {
  type ChatParticipantHoverProfile,
  chatParticipantProfileForDirectTarget,
  formatRoomMarkdownContent,
  type MentionHoverUserLookup,
  mentionDirectTargetFromAttributes,
} from "./room-helpers";

interface RoomMentionHoverLookups {
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, MentionHoverUserLookup>;
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirect?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  interactive?: boolean;
}

// A message's own headings ("# Report", "### Next steps") keep their element
// and prose size, but not the heading role: the room's name stays the page's
// heading, and a busy channel's outline does not fill with message text.
const MESSAGE_HEADINGS: Components = Object.fromEntries(
  (["h1", "h2", "h3", "h4", "h5", "h6"] as const).map((Tag) => [
    Tag,
    ({ node: _node, ...props }: ComponentProps<typeof Tag> & ExtraProps) => (
      <Tag role="none" {...props} />
    ),
  ]),
);

function RoomMentionHoverSpan({
  node,
  children,
  className,
  lookupsRef,
  ...props
}: {
  node?: unknown;
  children?: ReactNode;
  className?: string;
  lookupsRef: MutableRefObject<RoomMentionHoverLookups>;
} & Record<string, unknown>) {
  const lookups = lookupsRef.current;
  const nodeProperties =
    node && typeof node === "object" && "properties" in node
      ? ((node as { properties?: Record<string, unknown> }).properties ?? {})
      : {};
  const target = mentionDirectTargetFromAttributes({
    ...nodeProperties,
    ...props,
  });
  const profile = target
    ? chatParticipantProfileForDirectTarget(target, {
        coworkersById: lookups.coworkersById,
        sokoBotsById: lookups.sokoBotsById,
        usersById: lookups.usersById,
      })
    : null;
  const span = (
    <span className={className} {...props}>
      {children}
    </span>
  );
  if (!profile) {
    return span;
  }
  return (
    <ChatParticipantHoverCard
      profile={profile}
      currentUserId={lookups.currentUserId}
      canOpenHumanDirect={lookups.canOpenHumanDirect}
      onOpenDirect={lookups.onOpenDirect}
      isOpeningDirect={
        lookups.openingDirectParticipantKey === participantDirectKey(profile)
      }
      isDirectActionBusy={lookups.openingDirectParticipantKey != null}
      interactive={lookups.interactive ?? true}
      openDelay={100}
      closeDelay={300}
    >
      {span}
    </ChatParticipantHoverCard>
  );
}

export function RoomMessageMarkdown({
  content,
  enableMermaid = false,
  embedImageLinks = false,
  markdownClassName,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks = [],
  currentUserId,
  canOpenHumanDirect = false,
  onOpenDirectMessage,
  openingDirectParticipantKey = null,
  hoverInteractive = true,
}: {
  content: string;
  enableMermaid?: boolean;
  /** Settled messages only; see `Markdown`. */
  embedImageLinks?: boolean;
  markdownClassName?: string;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, MentionHoverUserLookup>;
  usersBySlug?: Map<string, MentionHoverUserLookup>;
  channelLinks?: readonly ChannelLinkTarget[];
  currentUserId?: string;
  canOpenHumanDirect?: boolean;
  onOpenDirectMessage?: (profile: ChatParticipantHoverProfile) => void;
  openingDirectParticipantKey?: string | null;
  hoverInteractive?: boolean;
}) {
  const lookups: RoomMentionHoverLookups = {
    coworkersById,
    sokoBotsById,
    usersById,
    currentUserId,
    canOpenHumanDirect,
    onOpenDirect: onOpenDirectMessage,
    openingDirectParticipantKey,
    interactive: hoverInteractive,
  };
  const lookupsRef = useRef(lookups);
  lookupsRef.current = lookups;
  const t = useTranslations("App.Channels");

  const components = useMemo<Components>(
    () => ({
      ...MESSAGE_HEADINGS,
      span: (props) => (
        <RoomMentionHoverSpan {...props} lookupsRef={lookupsRef} />
      ),
      // Non-interactive text sits inside a button (a quote's jump target),
      // where a link would nest one control inside another.
      ...(hoverInteractive ? {} : { a: ({ children }) => <>{children}</> }),
    }),
    [hoverInteractive],
  );

  if (!content.trim()) {
    return null;
  }

  return (
    <ContactMentionScope>
      <Markdown
        enableMermaid={enableMermaid}
        embedImageLinks={embedImageLinks}
        className={markdownClassName}
        components={components}
      >
        {formatRoomMarkdownContent({
          content,
          coworkersById,
          coworkersBySlug,
          sokoBotsById,
          sokoBotsBySlug,
          usersById,
          usersBySlug,
          channelLinks,
          mentionAllLabel: t("MentionAll.label"),
        })}
      </Markdown>
    </ContactMentionScope>
  );
}
