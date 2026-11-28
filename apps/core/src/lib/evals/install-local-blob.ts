import { register } from "node:module";
import { pathToFileURL } from "node:url";

/**
 * Points every later import of `@vercel/blob` at the on-disk stand-in and of
 * `ably` at the no-op realtime stand-in. Call before any Core module loads (a
 * module already holding the real client keeps it). Local only; the outbound
 * guard refuses any real Blob or Ably host.
 */
export function installLocalBlob(dir: string): void {
  if (process.env.VERCEL) throw new Error("The local Blob store is local only");
  process.env.EVAL_LOCAL_BLOB_DIR = dir;
  const here = new URL(".", import.meta.url);
  const stub = (file: string) =>
    pathToFileURL(new URL(file, here).pathname).href;
  register(new URL("local-blob-hooks.mjs", here), {
    data: {
      stubs: {
        "@vercel/blob": stub("local-blob.ts"),
        ably: stub("local-ably.ts"),
      },
    },
  });
}
