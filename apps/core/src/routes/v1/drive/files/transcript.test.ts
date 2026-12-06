import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { forgetDriveRooms } from "@/lib/drive-blob";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountTranscript from "./transcript.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const state = vi.hoisted(() => ({
  files: new Map<string, { bytes: Uint8Array; contentType: string }>(),
  /** Catalog display names by pathname. */
  names: new Map<
    string,
    {
      id: string;
      displayName: string;
      sizeBytes?: number | null;
      contentRevision?: number;
      lifecycle?: string;
    }
  >(),
  member: true,
  rooms: [] as {
    folderPath: string;
    storage: string;
    createdByUserId: string;
    colleagues: { userId: string }[];
  }[],
}));
const spies = vi.hoisted(() => ({
  transcribe: vi.fn(async () => "Hello from the call."),
  put: vi.fn(),
  reserve: vi.fn(async () => ({ resourceId: "res_1", versionId: "v1" })),
  activate: vi.fn(
    async (): Promise<{ resourceId: string } | null> => ({
      resourceId: "res_1",
    }),
  ),
  nudge: vi.fn(),
  readImage: vi.fn(async () => "# Receipt\n\nTotal 12.50"),
}));

vi.mock("@/lib/image-text", () => ({ readImageText: spies.readImage }));

vi.mock("@/lib/voice-transcription", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice-transcription")>()),
  transcribeVoice: spies.transcribe,
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: spies.reserve,
  activateDriveUploadResource: spies.activate,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: spies.nudge,
}));
vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: vi.fn(async () => ({ workspaceId: "ws_1" })),
}));
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveHead: vi.fn(async (pathname: string) => {
    const file = state.files.get(pathname);
    return file
      ? { size: file.bytes.byteLength, contentType: file.contentType }
      : null;
  }),
  drivePut: spies.put,
  driveDel: vi.fn(async (pathnames: string[]) => {
    for (const pathname of pathnames) state.files.delete(pathname);
  }),
  driveHasAny: vi.fn(async (prefix: string) =>
    [...state.files.keys()].some((pathname) => pathname.startsWith(prefix)),
  ),
  driveRead: vi.fn(async (pathname: string) => {
    const file = state.files.get(pathname);
    return file ? { stream: new Response(Buffer.from(file.bytes)).body } : null;
  }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    dataRoom: { findMany: vi.fn(async () => state.rooms) },
    fileResource: {
      findUnique: vi.fn(
        async (args: {
          where: {
            workspaceId_sourceKind_sourceScope_sourceId: { sourceId: string };
          };
        }) =>
          state.names.get(
            args.where.workspaceId_sourceKind_sourceScope_sourceId.sourceId,
          ) ?? null,
      ),
    },
    member: {
      findUnique: vi.fn(async () =>
        state.member
          ? { role: "member", organization: { id: "org_1", name: "Org" } }
          : null,
      ),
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
const CALL = `${DRIVE}/Calls/Kickoff.m4a`;

function transcribe(pathname: string) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", MEMBER);
    c.set("requestId", "req_123");
    await next();
  });
  mountTranscript(app);
  return app.request("/transcript", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pathname }),
  });
}

function readTranscript(pathname: string) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", MEMBER);
    c.set("requestId", "req_123");
    await next();
  });
  mountTranscript(app);
  return app.request(`/transcript?pathname=${encodeURIComponent(pathname)}`);
}

function addFile(pathname: string, contentType = "audio/m4a", size = 16) {
  state.files.set(pathname, { bytes: new Uint8Array(size), contentType });
}

beforeEach(() => {
  forgetDriveRooms();
  state.files.clear();
  state.names.clear();
  state.member = true;
  state.rooms = [];
  vi.clearAllMocks();
  spies.put.mockImplementation(async (pathname: string) => {
    state.files.set(pathname, {
      bytes: new Uint8Array(1),
      contentType: "text/markdown",
    });
  });
});

describe("POST /drive/files/transcript", () => {
  it("saves what was said as Markdown beside the recording", async () => {
    addFile(CALL);
    state.names.set(CALL, { id: "rec_1", displayName: "Kickoff call.m4a" });
    const response = await transcribe(CALL);
    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({
      id: "res_1",
      name: "Kickoff call transcript.md",
      pathname: `${DRIVE}/Calls/Kickoff transcript.md`,
    });
    const [target, body, options] = spies.put.mock.calls[0];
    expect(target).toBe(`${DRIVE}/Calls/Kickoff transcript.md`);
    expect(new TextDecoder().decode(body)).toBe("Hello from the call.\n");
    expect(options).toMatchObject({
      contentType: "text/markdown",
      allowOverwrite: false,
    });
    expect(spies.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: "Kickoff call transcript.md" }),
    );
    expect(spies.nudge).toHaveBeenCalled();
  });

  it("saves the text in an image as `<image> text.md`", async () => {
    const photo = `${DRIVE}/Scans/Receipt.jpg`;
    addFile(photo, "image/jpg");
    const response = await transcribe(photo);
    expect(response.status).toBe(201);
    expect((await response.json()).data).toMatchObject({
      name: "Receipt text.md",
      pathname: `${DRIVE}/Scans/Receipt text.md`,
    });
    expect(spies.readImage).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "image/jpeg",
    );
    expect(spies.transcribe).not.toHaveBeenCalled();
    const [, body] = spies.put.mock.calls[0];
    expect(new TextDecoder().decode(body)).toBe(
      "Text from Receipt.jpg\n\n# Receipt\n\nTotal 12.50\n",
    );
  });

  it("refuses an image with no readable text", async () => {
    addFile(`${DRIVE}/sky.png`, "image/png");
    spies.readImage.mockResolvedValueOnce("");
    const response = await transcribe(`${DRIVE}/sky.png`);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ kind: "no_speech" });
    expect(spies.put).not.toHaveBeenCalled();
  });

  it("refuses a file named like an image that is not one", async () => {
    addFile(`${DRIVE}/fake.jpg`, "audio/m4a");
    const response = await transcribe(`${DRIVE}/fake.jpg`);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ kind: "not_recording" });
    expect(spies.readImage).not.toHaveBeenCalled();
  });

  it("reads a recording stored with a generic type by its name", async () => {
    addFile(`${DRIVE}/clip.mp4`, "application/octet-stream");
    expect((await transcribe(`${DRIVE}/clip.mp4`)).status).toBe(201);
  });

  it("keeps a file that took the name while the model ran", async () => {
    addFile(CALL);
    const target = `${DRIVE}/Calls/Kickoff transcript.md`;
    state.names.set(target, {
      id: "other",
      displayName: "Kickoff transcript.md",
    });
    spies.put.mockImplementationOnce(async () => {
      addFile(target, "text/markdown");
      throw new Error("This blob already exists");
    });
    const response = await transcribe(CALL);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "transcript_exists",
      id: "other",
      name: "Kickoff transcript.md",
    });
    expect(spies.reserve).not.toHaveBeenCalled();
    expect(spies.activate).not.toHaveBeenCalled();
  });

  it("passes on a storage failure that left no file", async () => {
    addFile(CALL);
    spies.put.mockRejectedValueOnce(new Error("store down"));
    expect((await transcribe(CALL)).status).toBe(500);
    expect(spies.reserve).not.toHaveBeenCalled();
  });

  it("refuses a file that is not a recording", async () => {
    addFile(`${DRIVE}/Notes.pdf`, "application/pdf");
    const response = await transcribe(`${DRIVE}/Notes.pdf`);
    expect(response.status).toBe(422);
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("refuses a recording over the size cap before reading it", async () => {
    addFile(CALL, "audio/m4a", 10 * 1024 * 1024 + 1);
    expect((await transcribe(CALL)).status).toBe(413);
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("keeps an existing transcript and names it", async () => {
    addFile(CALL);
    addFile(`${DRIVE}/Calls/Kickoff transcript.md`, "text/markdown");
    state.names.set(`${DRIVE}/Calls/Kickoff transcript.md`, {
      id: "t_1",
      displayName: "Kickoff transcript.md",
    });
    const response = await transcribe(CALL);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ id: "t_1" });
    expect(spies.transcribe).not.toHaveBeenCalled();
    expect(spies.put).not.toHaveBeenCalled();
  });

  it("saves nothing when nothing was said", async () => {
    addFile(CALL);
    spies.transcribe.mockResolvedValueOnce("");
    expect((await transcribe(CALL)).status).toBe(422);
    expect(spies.put).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing recording", async () => {
    expect((await transcribe(CALL)).status).toBe(404);
  });

  it("refuses a non-member", async () => {
    addFile(CALL);
    state.member = false;
    expect((await transcribe(CALL)).status).toBe(403);
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("hides a data room the caller is not in", async () => {
    const inRoom = `${DRIVE}/Room/Pitch.m4a`;
    addFile(inRoom);
    state.rooms = [
      {
        folderPath: "Room",
        storage: "PRIVATE",
        createdByUserId: "someone_else",
        colleagues: [],
      },
    ];
    expect((await transcribe(inRoom)).status).toBe(404);
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("never writes into a data room the caller is not in", async () => {
    addFile(`${DRIVE}/Pitch.m4a`);
    state.rooms = [
      {
        folderPath: "Pitch transcript.md",
        storage: "PRIVATE",
        createdByUserId: "someone_else",
        colleagues: [],
      },
    ];
    expect((await transcribe(`${DRIVE}/Pitch.m4a`)).status).toBe(404);
    expect(spies.transcribe).not.toHaveBeenCalled();
    expect(spies.put).not.toHaveBeenCalled();
  });

  it.each([
    [
      "reserving",
      () => spies.reserve.mockRejectedValueOnce(new Error("db down")),
    ],
    ["activating", () => spies.activate.mockResolvedValueOnce(null)],
  ])(
    "removes its file when %s the catalog row fails, so a retry works",
    async (_step, fail) => {
      addFile(CALL);
      const target = `${DRIVE}/Calls/Kickoff transcript.md`;
      fail();
      expect((await transcribe(CALL)).status).toBe(500);
      expect(state.files.has(target)).toBe(false);

      expect((await transcribe(CALL)).status).toBe(201);
      expect(state.files.has(target)).toBe(true);
    },
  );

  it("refuses a name a folder already has", async () => {
    addFile(CALL);
    addFile(`${DRIVE}/Calls/Kickoff transcript.md/notes.txt`, "text/plain");
    const response = await transcribe(CALL);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ kind: "transcript_exists" });
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("gives the name back when a folder took it while the model ran", async () => {
    addFile(CALL);
    const target = `${DRIVE}/Calls/Kickoff transcript.md`;
    spies.transcribe.mockImplementationOnce(async () => {
      addFile(`${target}/notes.txt`, "text/plain");
      return "Hello.";
    });
    expect((await transcribe(CALL)).status).toBe(409);
    expect(state.files.has(target)).toBe(false);
    expect(spies.reserve).not.toHaveBeenCalled();
  });
});

describe("GET /drive/files/transcript", () => {
  const TARGET = `${DRIVE}/Calls/Kickoff transcript.md`;

  it("finds the transcript beside the recording by its exact path", async () => {
    addFile(CALL);
    state.names.set(TARGET, {
      id: "t_1",
      displayName: "Kickoff call transcript.md",
      sizeBytes: 40,
      contentRevision: 2,
      lifecycle: "ACTIVE",
    });
    const response = await readTranscript(CALL);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      id: "t_1",
      name: "Kickoff call transcript.md",
      pathname: TARGET,
      sizeBytes: 40,
      contentRevision: 2,
    });
    expect(spies.transcribe).not.toHaveBeenCalled();
  });

  it("finds an image's text file beside it", async () => {
    addFile(`${DRIVE}/Scans/Receipt.jpg`, "image/jpeg");
    state.names.set(`${DRIVE}/Scans/Receipt text.md`, {
      id: "t_2",
      displayName: "Receipt text.md",
      lifecycle: "ACTIVE",
    });
    const response = await readTranscript(`${DRIVE}/Scans/Receipt.jpg`);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ id: "t_2" });
  });

  it("answers 404 when there is no transcript, or only one still being saved", async () => {
    addFile(CALL);
    expect((await readTranscript(CALL)).status).toBe(404);
    state.names.set(TARGET, {
      id: "t_1",
      displayName: "Kickoff call transcript.md",
      lifecycle: "PENDING",
    });
    expect((await readTranscript(CALL)).status).toBe(404);
  });

  it("answers 422 for a malformed path", async () => {
    const response = await readTranscript(`${DRIVE}/Calls/../Kickoff.m4a`);
    expect(response.status).toBe(422);
  });

  it("hides a transcript in a data room the caller is not in", async () => {
    const inRoom = `${DRIVE}/Room/Pitch.m4a`;
    addFile(inRoom);
    state.names.set(`${DRIVE}/Room/Pitch transcript.md`, {
      id: "t_2",
      displayName: "Pitch transcript.md",
      lifecycle: "ACTIVE",
    });
    state.rooms = [
      {
        folderPath: "Room",
        storage: "PRIVATE",
        createdByUserId: "someone_else",
        colleagues: [],
      },
    ];
    expect((await readTranscript(inRoom)).status).toBe(404);
  });
});
