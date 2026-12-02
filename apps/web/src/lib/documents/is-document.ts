import { fetchFolderFile } from "@/lib/utils/file-search.client";

/** Files the Document editor opens: Markdown and plain text uploaded to Files. */
export function isDocumentFile(file: {
  displayName: string;
  sourceKind?: string;
}): boolean {
  return (
    (file.sourceKind === undefined || file.sourceKind === "DRIVE_UPLOAD") &&
    /\.(md|markdown|txt)$/i.test(file.displayName)
  );
}

/** Loads the editor chunk ahead of the click. */
export function prefetchDocumentEditor() {
  void import("@/components/documents/document-editor");
}

/**
 * Opens a Files item known only by its Drive pathname (a folder card) as a
 * Document: finds the file's id, then goes there. Where there is no id, the
 * caller's own viewer is the fallback.
 */
export async function openDocumentByPathname(
  pathname: string,
): Promise<boolean> {
  const [, kind, owner, ...rest] = pathname.split("/");
  const name = rest.pop();
  if (!name || !owner) return false;
  const file = await fetchFolderFile({
    store:
      kind === "organizations"
        ? { scope: "org", organizationId: owner }
        : { scope: "me" },
    folder: rest.join("/"),
    name,
  }).catch(() => null);
  if (!file) return false;
  window.location.assign(`/documents/${file.id}`);
  return true;
}
