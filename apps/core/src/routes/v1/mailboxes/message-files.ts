import type { z } from "@hono/zod-openapi";
import { MAILBOX_MAX_FILES, MAILBOX_MAX_FILES_BYTES } from "@sokosumi/utils";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

import { unprocessableEntity } from "@/helpers/error";
import { filesTooLarge } from "@/lib/mailbox/attachments";

/** The longest text with its JSON escapes, and the form around the files. */
const MESSAGE_BYTES = 512 * 1024;

type WithFiles = MiddlewareHandler<{ Variables: { files: File[] } }>;

const FORM_FIELDS = new Set(["message", "files"]);

/**
 * Takes the files out of a form and hands on its `message` as the JSON body,
 * so a route checks one schema whether or not there are files.
 */
export const messageWithFiles: [WithFiles, WithFiles] = [
  bodyLimit({
    maxSize: MAILBOX_MAX_FILES_BYTES + MESSAGE_BYTES,
    onError: () => {
      throw filesTooLarge();
    },
  }),
  async (c, next) => {
    c.set("files", []);
    if (!/^multipart\/form-data/i.test(c.req.header("content-type") ?? ""))
      return next();
    const { raw } = c.req;
    const form = await raw.formData().catch(() => null);
    const message = form?.get("message");
    const files = form?.getAll("files") ?? [];
    if (
      typeof message !== "string" ||
      [...(form?.keys() ?? [])].some((field) => !FORM_FIELDS.has(field)) ||
      !files.every((file) => file instanceof File)
    )
      throw unprocessableEntity("A form takes one message and files");
    c.set("files", files);
    const headers = new Headers(raw.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    c.req.raw = new Request(raw.url, {
      method: raw.method,
      headers,
      body: message,
      signal: raw.signal,
    });
    return next();
  },
];

/** Files the caller would believe saved or sent, though the draft keeps its own. */
export function requireFilesTaken(files: File[], replaceFiles?: boolean) {
  if (files.length > 0 && !replaceFiles)
    throw unprocessableEntity("Files need replaceFiles");
}

/**
 * The two bodies {@link messageWithFiles} takes. The type names only JSON: that
 * is what reaches the handler.
 */
export function messageContent<T extends z.ZodType>(
  name: string,
  schema: T,
): { "application/json": { schema: T } } {
  const content = {
    "application/json": { schema },
    "multipart/form-data": {
      schema: {
        type: "object" as const,
        required: ["message"],
        properties: {
          message: { $ref: `#/components/schemas/${name}` },
          files: {
            type: "array" as const,
            maxItems: MAILBOX_MAX_FILES,
            items: { type: "string" as const, format: "binary" },
          },
        },
      },
    },
  };
  return content;
}
