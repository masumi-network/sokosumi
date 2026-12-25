import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { saveMailboxThreadNote } from "./mailbox-note.service";

const mocks = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock("@sentry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/node")>()),
  captureException: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("./mailbox-thread.service", () => ({ asMailboxReplier: mocks.write }));

const SRC = join(import.meta.dirname, "..");

describe("Mailbox internal notes", () => {
  it("are read and written by these files only, none of which sends mail", () => {
    const files = globSync("**/*.ts", { cwd: SRC }).filter(
      (file) =>
        !file.endsWith(".test.ts") &&
        /mailbox-note\.service|mailboxThreadNote\b|mailbox_thread_note|\breadMailboxThread\b/.test(
          readFileSync(join(SRC, file), "utf8"),
        ),
    );
    expect(files.sort()).toEqual([
      "routes/v1/mailboxes/[id]/threads/[threadId]/get.ts",
      "routes/v1/mailboxes/[id]/threads/[threadId]/notes/[noteId]/delete.ts",
      "routes/v1/mailboxes/[id]/threads/[threadId]/notes/post.ts",
      "services/mailbox-close.service.ts",
      "services/mailbox-disconnect.service.ts",
      "services/mailbox-note.service.ts",
      // Reads who wrote a note, never its text.
      "services/mailbox-notification.service.ts",
      "services/mailbox-read.service.ts",
    ]);
  });

  const text = "canary: they will not renew";
  const failSave = async (error: Error) => {
    mocks.write.mockRejectedValue(error);
    const app = new Hono();
    app.onError(errorHandler);
    app.post("/", async (c) =>
      c.json(
        await saveMailboxThreadNote(
          {} as never,
          { mailboxId: "mailbox", threadId: "one" },
          { id: "note", text },
        ),
      ),
    );
    return (await app.request("/", { method: "POST" })).status;
  };

  it("never reach Sentry with a failed save, which Prisma quotes the text in", async () => {
    const error = new Error(
      `Invalid invocation: { data: { text: "${text}" } }`,
      { cause: new Error(text) },
    );
    error.name = "PrismaClientValidationError";
    expect(await failSave(error)).toBe(500);
    const capture = vi.mocked(Sentry.captureException);
    expect(capture).toHaveBeenCalledOnce();
    const [reported] = capture.mock.calls[0] ?? [];
    expect(inspect(reported)).not.toContain("canary");
    expect(reported).toMatchObject({
      name: "PrismaClientValidationError",
      message: "Saving an internal note failed",
    });
  });

  it("keep the answer of a refused save and of a busy database", async () => {
    expect(await failSave(notFound("Not Found"))).toBe(404);
    expect(
      await failSave(new Error("timeout exceeded when trying to connect")),
    ).toBe(503);
  });
});
