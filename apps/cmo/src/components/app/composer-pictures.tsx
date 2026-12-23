"use client";

import { ImagePlus, X } from "lucide-react";
import { useRef, useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import {
  type ChatPicture,
  chatPicturePayload,
  MAX_CHAT_PICTURES,
  PICTURE_TYPES,
} from "../../lib/chat-pictures";

export type UploadChatPicture = (
  filename: string,
  picture: string,
) => Promise<{ picture: ChatPicture | null; error: string | null }>;

/** A picture in the message box, not sent yet. */
export interface PickedPicture {
  id: string;
  name: string;
  file: File;
  /** The browser's own copy, for the preview. */
  preview: string;
  /** Where Core keeps it, once a send uploaded it. */
  sent?: ChatPicture;
}

class PictureError extends Error {}

/**
 * The pictures in the message box: picking, removing and uploading them.
 * Without `upload` Cuso cannot see pictures, and a pasted or dropped one is
 * refused out loud instead of vanishing.
 */
export function useComposerPictures(upload: UploadChatPicture | undefined) {
  const [picked, setPicked] = useState<PickedPicture[]>([]);
  const [error, setError] = useState<string | null>(null);

  function add(files: Iterable<File>) {
    const all = [...files];
    if (all.length === 0) return;
    if (!upload) {
      setError(
        `${AGENT_NAME} can't see pictures yet. Tell him in words what it shows.`,
      );
      return;
    }
    const pictures = all.filter((file) => PICTURE_TYPES.includes(file.type));
    const room = Math.max(0, MAX_CHAT_PICTURES - picked.length);
    setError(
      pictures.length < all.length
        ? "Choose PNG, JPEG or WebP pictures."
        : pictures.length > room
          ? `You can send up to ${MAX_CHAT_PICTURES} pictures at once.`
          : null,
    );
    setPicked([
      ...picked,
      ...pictures.slice(0, room).map((file) => ({
        id: crypto.randomUUID(),
        name: file.name || "picture",
        file,
        preview: URL.createObjectURL(file),
      })),
    ]);
  }

  function remove(id: string) {
    setError(null);
    setPicked((current) =>
      current.filter((picture) => {
        if (picture.id !== id) return true;
        URL.revokeObjectURL(picture.preview);
        return false;
      }),
    );
  }

  /** Empties the box for a send and hands over what was in it. */
  function take(): PickedPicture[] {
    setPicked([]);
    setError(null);
    return picked;
  }

  /** Puts pictures that did not send back, with the reason. */
  function putBack(pictures: PickedPicture[], reason: unknown) {
    setPicked((current) => [...pictures, ...current]);
    if (reason instanceof PictureError) setError(reason.message);
  }

  /** Uploads each picture once: one a failed send already uploaded is kept. */
  async function uploadAll(pictures: PickedPicture[]): Promise<ChatPicture[]> {
    const sent: ChatPicture[] = [];
    for (const picture of pictures) {
      if (!picture.sent) {
        const payload = await chatPicturePayload(picture.file).catch(() => {
          throw new PictureError(
            `${picture.name} could not be read. Choose another picture.`,
          );
        });
        const result = await upload?.(picture.name, payload);
        if (!result?.picture)
          throw new PictureError(
            result?.error ?? "The picture could not be sent. Try again.",
          );
        picture.sent = result.picture;
      }
      sent.push(picture.sent);
    }
    return sent;
  }

  return {
    picked,
    error,
    /** Pictures put back beside newly picked ones: too many for Cuso to see. */
    tooMany: picked.length > MAX_CHAT_PICTURES,
    add,
    remove,
    take,
    putBack,
    uploadAll,
  };
}

/** The picked pictures above the message box, each with its own remove button. */
export function PickedPictures({
  pictures,
  onRemove,
}: {
  pictures: readonly PickedPicture[];
  onRemove: (id: string) => void;
}) {
  if (pictures.length === 0) return null;
  return (
    <ul className="composer-pictures" aria-label="Pictures to send">
      {pictures.map((picture) => (
        <li key={picture.id}>
          <img src={picture.preview} alt={picture.name} />
          <button
            type="button"
            aria-label={`Remove ${picture.name}`}
            onClick={() => onRemove(picture.id)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function AddPicturesButton({
  onAdd,
}: {
  onAdd: (files: File[]) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={field}
        type="file"
        multiple
        hidden
        accept={PICTURE_TYPES.join(",")}
        aria-label="Pictures"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) onAdd(files);
        }}
      />
      <button
        type="button"
        className="composer-add"
        aria-label="Add pictures"
        title="Add pictures"
        onClick={() => field.current?.click()}
      >
        <ImagePlus size={18} aria-hidden="true" />
      </button>
    </>
  );
}

/** The pictures of a message in the chat; each opens in full. */
export function MessagePictures({
  pictures,
}: {
  pictures: readonly ChatPicture[] | undefined;
}) {
  if (!pictures?.length) return null;
  return (
    <div className="msg-pictures">
      {pictures.map((picture) => (
        <a
          key={picture.url}
          href={picture.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${picture.name}`}
        >
          <img src={picture.url} alt={picture.name} />
        </a>
      ))}
    </div>
  );
}
