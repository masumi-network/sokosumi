import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { forgetDriveRooms } from "@/lib/drive-blob";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { tidyRows } from "@/lib/image-table";
import type { AuthenticationContext } from "@/middleware/auth";
import mountImageTable from "./image-table.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const state = vi.hoisted(() => ({
  files: new Map<string, { bytes: Uint8Array; contentType: string }>(),
  names: new Map<string, string>(),
  member: true,
}));
const spies = vi.hoisted(() => ({
  read: vi.fn(
    async (): Promise<string[][]> => [
      ["Item", "Price"],
      ["Croissant", "3.50"],
    ],
  ),
}));

vi.mock("@/lib/image-table", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/image-table")>()),
  readImageTable: spies.read,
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
  driveRead: vi.fn(async (pathname: string) => {
    const file = state.files.get(pathname);
    return file ? { stream: new Response(Buffer.from(file.bytes)).body } : null;
  }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    dataRoom: { findMany: vi.fn(async () => []) },
    fileResource: {
      findUnique: vi.fn(
        async (args: {
          where: {
            workspaceId_sourceKind_sourceScope_sourceId: { sourceId: string };
          };
        }) => {
          const name = state.names.get(
            args.where.workspaceId_sourceKind_sourceScope_sourceId.sourceId,
          );
          return name ? { displayName: name } : null;
        },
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
const MENU = `${DRIVE}/Menu.jpg`;

function readTable(pathname: string) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", MEMBER);
    c.set("requestId", "req_123");
    await next();
  });
  mountImageTable(app);
  return app.request("/image-table", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pathname }),
  });
}

function addFile(pathname: string, contentType = "image/jpeg", size = 16) {
  state.files.set(pathname, { bytes: new Uint8Array(size), contentType });
}

beforeEach(() => {
  forgetDriveRooms();
  state.files.clear();
  state.names.clear();
  state.member = true;
  vi.clearAllMocks();
});

describe("POST /drive/files/image-table", () => {
  it("returns the rows read from the image and saves nothing", async () => {
    addFile(MENU);
    const response = await readTable(MENU);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      rows: [
        ["Item", "Price"],
        ["Croissant", "3.50"],
      ],
    });
    expect(spies.read).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "image/jpeg",
    );
  });

  it("reads an image stored with a generic type by its catalog name", async () => {
    const path = `${DRIVE}/upload-1`;
    addFile(path, "application/octet-stream");
    state.names.set(path, "Price list.png");
    expect((await readTable(path)).status).toBe(200);
    expect(spies.read).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "image/png",
    );
  });

  it("refuses a file that is not a readable image", async () => {
    addFile(`${DRIVE}/logo.gif`, "image/gif");
    const response = await readTable(`${DRIVE}/logo.gif`);
    expect(response.status).toBe(422);
    expect((await response.json()).kind).toBe("not_image");
    expect(spies.read).not.toHaveBeenCalled();
  });

  it("refuses an image over the size limit before reading it", async () => {
    addFile(MENU, "image/jpeg", 10 * 1024 * 1024 + 1);
    expect((await readTable(MENU)).status).toBe(413);
    expect(spies.read).not.toHaveBeenCalled();
  });

  it("says when the image holds no table", async () => {
    addFile(MENU);
    spies.read.mockResolvedValueOnce([["Item"]]);
    const response = await readTable(MENU);
    expect(response.status).toBe(422);
    expect((await response.json()).kind).toBe("no_table");
  });

  it("answers 404 for a missing image", async () => {
    expect((await readTable(MENU)).status).toBe(404);
  });

  it("refuses someone outside the organization", async () => {
    addFile(MENU);
    state.member = false;
    expect((await readTable(MENU)).status).toBe(403);
    expect(spies.read).not.toHaveBeenCalled();
  });
});

describe("tidyRows", () => {
  it("trims cells, drops blank rows and pads rows to one width", () => {
    expect(
      tidyRows([
        [" Item ", "Price", "Note"],
        ["", " "],
        ["Tea", "2"],
      ]),
    ).toEqual([
      ["Item", "Price", "Note"],
      ["Tea", "2", ""],
    ]);
  });

  it("is empty for an image without a table", () => {
    expect(tidyRows([])).toEqual([]);
  });
});
