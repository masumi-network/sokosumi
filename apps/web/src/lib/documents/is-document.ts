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
