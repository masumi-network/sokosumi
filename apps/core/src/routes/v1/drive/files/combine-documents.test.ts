import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { driveRead, forgetDriveRooms } from "@/lib/drive-blob";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountCombineDocuments from "./combine-documents.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

// Storage and the catalog are fakes; the access gates and room rules are the
// real ones, reading this Prisma fake.
const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** Pathnames whose read streams far more than HEAD reported. */
  huge: new Set<string>(),
  /** Chunks a huge read handed out before it was cancelled. */
  pulled: 0,
  /** False: the caller is not in this organization. */
  member: true,
  rooms: [] as {
    folderPath: string;
    storage: string;
    createdByUserId: string;
    colleagues: { userId: string }[];
  }[],
}));

const writes = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  nudge: vi.fn(),
  reserve: vi.fn(),
  activate: vi.fn(async () => ({ resourceId: "doc_1" })),
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: writes.nudge,
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: writes.reserve,
  activateDriveUploadResource: writes.activate,
}));
vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: vi.fn(async () => ({ workspaceId: "ws_1" })),
}));

const CHUNK = new Uint8Array(1024 * 1024);
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveHead: vi.fn(async (pathname: string) => {
    const text = state.files.get(pathname);
    return text === undefined
      ? null
      : { size: text.length, contentType: "text/markdown" };
  }),
  driveHasAny: vi.fn(async () => false),
  driveRead: vi.fn(async (pathname: string) => {
    const text = state.files.get(pathname);
    if (text === undefined) return null;
    if (!state.huge.has(pathname)) return { stream: new Response(text).body };
    return {
      stream: new ReadableStream<Uint8Array>({
        pull(controller) {
          state.pulled += 1;
          if (state.pulled > 100) controller.close();
          else controller.enqueue(CHUNK);
        },
      }),
    };
  }),
  drivePut: writes.put,
  driveDel: writes.del,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    dataRoom: { findMany: vi.fn(async () => state.rooms) },
    member: {
      findUnique: vi.fn(async () =>
        state.member
          ? { role: "member", organization: { id: "org_1", name: "Org" } }
          : null,
      ),
    },
    fileResource: {
      findMany: vi.fn(async () => [
        {
          sourceId: `${FOLDER}/monday_notes.md`,
          displayName: "Monday notes.md",
        },
      ]),
    },
  },
}));

const MEMBER: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: "org_1",
  role: "user",
  authenticationMethod: "session",
};

const DRIVE = "drive/organizations/org_1";
const FOLDER = `${DRIVE}/Notes`;

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", MEMBER);
    c.set("requestId", "req_123");
    await next();
  });
  mountCombineDocuments(app);
  return app;
}

function combine(pathnames: string[], filename = "Week report") {
  return createApp().request("/combine-documents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pathnames, filename }),
  });
}

beforeEach(() => {
  forgetDriveRooms();
  state.files.clear();
  state.huge.clear();
  state.pulled = 0;
  state.member = true;
  state.rooms = [];
  vi.clearAllMocks();
});

describe("POST /drive/files/combine-documents", () => {
  it("saves one Document next to the first source, sections in the chosen order", async () => {
    state.files.set(`${FOLDER}/monday_notes.md`, "# Done\n\nShipped.\n");
    state.files.set(`${DRIVE}/b.txt`, "Called the printer.");

    const response = await combine(
      [`${FOLDER}/monday_notes.md`, `${DRIVE}/b.txt`],
      "Week report.md",
    );

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({
      id: "doc_1",
      name: "Week report.md",
      pathname: `${FOLDER}/Week_report.md`,
    });
    const [target, bytes, options] = writes.put.mock.calls[0];
    expect(target).toBe(`${FOLDER}/Week_report.md`);
    expect(bytes.toString()).toBe(
      "## Monday notes\n\n### Done\n\nShipped.\n\n## b\n\nCalled the printer.\n",
    );
    expect(options).toMatchObject({ allowOverwrite: false });
    expect(writes.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: "Week report.md" }),
    );
    expect(writes.nudge).toHaveBeenCalled();
  });

  it("refuses to mix a data room's files with files outside it, reading and saving nothing", async () => {
    state.rooms = [
      {
        folderPath: "Notes",
        storage: "PRIVATE",
        createdByUserId: "user_123",
        colleagues: [],
      },
    ];
    state.files.set(`${DRIVE}/outside.md`, "x");
    state.files.set(`${FOLDER}/room.md`, "secret");

    const response = await combine([
      `${DRIVE}/outside.md`,
      `${FOLDER}/room.md`,
    ]);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "mixed_data_room",
      fileName: "room.md",
    });
    expect(writes.put).not.toHaveBeenCalled();
  });

  it("stops reading at the size cap and saves nothing", async () => {
    state.files.set(`${FOLDER}/a.md`, "small");
    state.files.set(`${FOLDER}/b.md`, "small");
    state.huge.add(`${FOLDER}/b.md`);

    const response = await combine([`${FOLDER}/a.md`, `${FOLDER}/b.md`]);

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ kind: "too_large" });
    // 5 MiB of 1 MiB chunks, plus at most the chunk that crossed it.
    expect(state.pulled).toBeLessThanOrEqual(7);
    expect(writes.put).not.toHaveBeenCalled();
  });

  it("says when the name is taken, without overwriting it", async () => {
    state.files.set(`${FOLDER}/a.md`, "a");
    state.files.set(`${FOLDER}/b.md`, "b");

    const response = await combine(
      [`${FOLDER}/a.md`, `${FOLDER}/b.md`],
      "a.md",
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "name_taken",
      fileName: "a.md",
    });
    expect(writes.put).not.toHaveBeenCalled();
  });

  it("names a source that is not a Markdown or text file", async () => {
    state.files.set(`${FOLDER}/a.md`, "a");
    state.files.set(`${FOLDER}/b.pdf`, "%PDF");

    const response = await combine([`${FOLDER}/a.md`, `${FOLDER}/b.pdf`]);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "not_document",
      fileName: "b.pdf",
    });
    expect(writes.put).not.toHaveBeenCalled();
  });

  it("hides a data room from a member who is not one of its people", async () => {
    state.rooms = [
      {
        folderPath: "Notes",
        storage: "PRIVATE",
        createdByUserId: "someone_else",
        colleagues: [],
      },
    ];
    state.files.set(`${FOLDER}/a.md`, "secret");
    state.files.set(`${FOLDER}/b.md`, "secret");

    const response = await combine([`${FOLDER}/a.md`, `${FOLDER}/b.md`]);

    expect(response.status).toBe(404);
    expect(driveRead).not.toHaveBeenCalled();
    expect(writes.put).not.toHaveBeenCalled();
  });

  it("refuses another organization's Drive", async () => {
    state.member = false;
    const other = "drive/organizations/org_2/Notes";
    state.files.set(`${other}/a.md`, "a");
    state.files.set(`${other}/b.md`, "b");

    const response = await combine([`${other}/a.md`, `${other}/b.md`]);

    expect(response.status).toBe(403);
    expect(driveRead).not.toHaveBeenCalled();
    expect(writes.put).not.toHaveBeenCalled();
  });
});
