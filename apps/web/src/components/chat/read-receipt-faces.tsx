import type { ChatRoomUserParticipant } from "@sokosumi/core-client";
import type { RoomReader } from "@/app/chat/hooks/use-room-read-receipts";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";

/** Faces shown before the rest collapse into a `+N`. */
export const READ_RECEIPT_FACE_CAP = 3;

/** What to call a member: their name, or the email until they have one. */
export function participantName(participant: ChatRoomUserParticipant): string {
  return participant.name || participant.email;
}

export function ParticipantAvatar({
  participant,
  className,
  monogram = false,
}: {
  participant: ChatRoomUserParticipant;
  className?: string;
  /** One initial instead of two, for faces too small to fit both. */
  monogram?: boolean;
}) {
  return (
    <Avatar className={className}>
      <AvatarImage src={participant.image ?? undefined} alt="" />
      <AvatarFallback className="bg-muted text-muted-foreground text-2xs">
        {getInitials(participantName(participant)).slice(0, monogram ? 1 : 2)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The faces sit under a message, where the receipt arrives the instant you
 * finish writing and has to not shout about it. Colour is most of what shouts,
 * even pulled back, so the stack sits grey at half opacity until the faces
 * themselves are hovered, focused or open. Opacity and grayscale are on the
 * stack, not each face: per-face opacity composites the overlap, so the seam
 * reads darker than the rest. They carry no ring: without it they sit in the
 * text lane rather than on it.
 *
 * It answers to a `group/seen-by` ancestor, so whatever wraps the faces owns
 * the hover, the focus ring and the open state. Named, because the message
 * row is a bare `group` and a bare `group-hover:` wakes on any `.group`
 * ancestor, so hovering the message would colour them. Tailwind 4 already
 * wraps `group-hover` in `@media (hover: hover)`, so a tap does not leave the
 * faces coloured.
 */
const QUIET_STACK =
  "opacity-50 grayscale group-hover/seen-by:opacity-100 group-hover/seen-by:grayscale-0 group-focus-visible/seen-by:opacity-100 group-focus-visible/seen-by:grayscale-0 group-data-[state=open]/seen-by:opacity-100 group-data-[state=open]/seen-by:grayscale-0 motion-safe:transition-[opacity,filter] motion-safe:duration-150";

interface ReadReceiptFacesProps {
  /** Readers, most-recent-read first, viewer already excluded. */
  readers: readonly RoomReader[];
}

/**
 * Overlapping faces, capped, with a `+N` for the rest. Purely presentational
 * and inert: whoever mounts it owns the accessible name, because a row of
 * unlabeled images is not a summary anyone can hear.
 */
export function ReadReceiptFaces({ readers }: ReadReceiptFacesProps) {
  const faces = readers.slice(0, READ_RECEIPT_FACE_CAP);
  const remainingCount = readers.length - faces.length;

  return (
    <span className={cn("flex -space-x-1", QUIET_STACK)}>
      {faces.map(({ participant }, index) => (
        <span
          key={participant.id}
          className="relative inline-flex size-4 shrink-0"
          style={{ zIndex: faces.length - index }}
          data-testid={`read-receipt-face-${participant.id}`}
        >
          <ParticipantAvatar
            participant={participant}
            className="size-full shadow-xs"
            monogram
          />
        </span>
      ))}
      {remainingCount > 0 ? (
        // The `+N` grows into a pill past one digit: two at `text-2xs` overflow 16px.
        <span
          className="bg-muted text-muted-foreground text-2xs relative inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-0.5 font-medium shadow-xs"
          style={{ zIndex: 0 }}
          aria-hidden
        >
          +{remainingCount}
        </span>
      ) : null}
    </span>
  );
}
