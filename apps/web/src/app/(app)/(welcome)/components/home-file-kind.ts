import { isTranscribableRecording } from "@sokosumi/utils";
import { isCroppableImage } from "@/app/drive/components/crop-for-social.utils";
import { effectiveType } from "@/app/drive/components/drive-file-preview";
import { isDocumentFile } from "@/lib/documents/is-document";
import { spreadsheetKind } from "@/lib/spreadsheet-file";

export type HomeFileKind =
  | "table"
  | "document"
  | "image"
  | "recording"
  | "file";

/** What Sokosumi can already do with a file of this name and type. */
export function homeFileKind(
  name: string,
  mimeType: string | null,
): HomeFileKind {
  const type = effectiveType(mimeType, name);
  if (spreadsheetKind(type, name)) return "table";
  if (isDocumentFile({ displayName: name })) return "document";
  if (isCroppableImage(type)) return "image";
  if (isTranscribableRecording(mimeType, name)) return "recording";
  return "file";
}
