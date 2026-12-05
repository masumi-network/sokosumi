/**
 * The folders a Drive file sits in, as Files shows them: a pathname is
 * `drive/<users|organizations>/<ownerId>/…folders/<file>`, so the first three
 * segments are storage, never a folder.
 */
export function documentFolders(pathname: string | null): string[] {
  return pathname ? pathname.split("/").filter(Boolean).slice(3, -1) : [];
}
