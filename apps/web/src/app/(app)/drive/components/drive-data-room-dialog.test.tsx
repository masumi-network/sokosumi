import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const api = vi.hoisted(() => ({
  createDataRoom: vi.fn(),
  closeDataRoom: vi.fn(),
}));
vi.mock("@/lib/utils/data-room.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/data-room.client")>()),
  ...api,
}));

import { driveQueryKeys } from "@/queries/drive";
import { DriveDataRoomDialog } from "./drive-data-room-dialog";

function renderWithClient(
  ui: ReactNode,
  client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  }),
) {
  return {
    client,
    ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>),
  };
}

const store = { scope: "org" as const, organizationId: "org_1" };
const room = {
  id: "room-1",
  folderPath: "Series A",
  storage: "private" as const,
  token: "tok",
  title: null,
  welcomeNote: null,
  company: null,
  logoFileId: null,
  allowedDomains: [],
  expiresAt: null,
  allowDownload: false,
  watermark: true,
  notifyOnFirstVisit: true,
  companyFromProfile: false,
  createdByUserId: "u1",
  createdAt: "2026-11-09T00:00:00.000Z",
};

describe("DriveDataRoomDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("makes the folder a data room and opens it to invite people", async () => {
    api.createDataRoom.mockResolvedValue({ ...room, storage: "moving_in" });
    const onChanged = vi.fn();
    const { client } = renderWithClient(
      <DriveDataRoomDialog
        store={store}
        folder={{ path: "Series A", name: "Series A", room: undefined }}
        onOpenChange={() => {}}
        onChanged={onChanged}
      />,
    );
    client.setQueryData(driveQueryKeys.dataRooms(store), []);
    expect(screen.getByText("makeDescriptionOrg")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    expect(api.createDataRoom).toHaveBeenCalledWith({
      store,
      folderPath: "Series A",
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(
      client.getQueryState(driveQueryKeys.dataRooms(store))?.isInvalidated,
    ).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("made");
    expect(router.push).toHaveBeenCalledWith(
      "/company/data-rooms/room-1?invite=1",
    );
  });

  it("shows Core's reason when the folder cannot be a room", async () => {
    api.createDataRoom.mockRejectedValue({
      message: "This folder holds a data room; a room cannot hold another",
    });
    renderWithClient(
      <DriveDataRoomDialog
        store={store}
        folder={{ path: "Deals", name: "Deals", room: undefined }}
        onOpenChange={() => {}}
        onChanged={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "make" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "This folder holds a data room; a room cannot hold another",
      ),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("closes a room only after the owner confirms", async () => {
    api.closeDataRoom.mockResolvedValue(undefined);
    const { client } = renderWithClient(
      <DriveDataRoomDialog
        store={store}
        folder={{ path: "Series A", name: "Series A", room }}
        onOpenChange={() => {}}
        onChanged={() => {}}
      />,
    );
    client.setQueryData(driveQueryKeys.dataRooms(store), [room]);
    expect(screen.getByText("storage.private")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "close" }));
    expect(api.closeDataRoom).not.toHaveBeenCalled();
    expect(await screen.findByText("closeDescription")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: "close" });
    await userEvent.click(buttons[buttons.length - 1]);
    await waitFor(() =>
      expect(api.closeDataRoom).toHaveBeenCalledWith({
        store,
        roomId: "room-1",
      }),
    );
    expect(
      client.getQueryState(driveQueryKeys.dataRooms(store))?.isInvalidated,
    ).toBe(true);
  });

  it("only points to the room from a folder inside it", () => {
    renderWithClient(
      <DriveDataRoomDialog
        store={store}
        folder={{ path: "Series A/Legal", name: "Legal", room }}
        onOpenChange={() => {}}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText("insideRoom")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "close" })).toBeNull();
  });
});
