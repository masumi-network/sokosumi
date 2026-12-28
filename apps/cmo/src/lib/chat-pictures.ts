import { chatRoomFileLinks } from "@sokosumi/utils";

/** What the owner can send: Core takes the same three. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];
/** Pictures in one message; Cuso looks at no more. */
export const MAX_CHAT_PICTURES = 4;
/** What Core takes for one picture. */
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_SIDE = 2048;
const PICTURE_NAME = /\.(png|jpe?g|webp|gif)$/i;

export interface ChatPicture {
  name: string;
  url: string;
}

/** A sent picture as it stands in the message. */
export function pictureMarkdown({ name, url }: ChatPicture): string {
  return `![${name}](${url})`;
}

/** A message's words apart from the pictures attached to it. */
export function splitChatPictures(content: string): {
  text: string;
  pictures: ChatPicture[];
} {
  const pictures = chatRoomFileLinks(content).filter(({ url }) =>
    PICTURE_NAME.test(new URL(url).pathname),
  );
  const urls = new Set(pictures.map(({ url }) => url));
  const text = content
    .replace(
      /!?\[[^[\]]{0,500}\]\((https:\/\/[^)\s]{1,2048})\)/g,
      (link, url: string) => (urls.has(url) ? "" : link),
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return pictures.length > 0
    ? { text, pictures }
    : { text: content, pictures: [] };
}

export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The picture scaled down in the browser to fit `maxSide`. */
export async function scalePicture(
  file: File,
  maxSide: number,
  type: string,
  quality: number,
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, type, quality),
  );
  if (!blob) throw new Error("Could not read the picture");
  return blob;
}

/**
 * The picture as Core takes it, base64. A small one goes as it is; a large
 * one is scaled down, keeping a transparent background.
 */
export async function chatPicturePayload(file: File): Promise<string> {
  if (file.size <= MAX_BYTES) return toBase64(file);
  const scaled = await scalePicture(
    file,
    MAX_SIDE,
    file.type === "image/jpeg" ? "image/jpeg" : "image/webp",
    0.9,
  );
  if (scaled.size > MAX_BYTES) throw new Error("The picture is too large");
  return toBase64(scaled);
}
