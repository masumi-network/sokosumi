import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { pushMock, listChatPeopleMock, createDirectRoomMock, toastErrorMock } =
  vi.hoisted(() => ({
    pushMock: vi.fn(),
    listChatPeopleMock: vi.fn(),
    createDirectRoomMock: vi.fn(),
    toastErrorMock: vi.fn(),
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

vi.mock("@/app/chat/actions", () => ({
  createDirectRoomAction: createDirectRoomMock,
  ensureCoworkerDirectRoomAction: vi.fn(),
  ensureSokoBotDirectRoomAction: vi.fn(),
}));

vi.mock("@/components/chat/organization-chat-events", () => ({
  notifyOrganizationChatRoomsChanged: vi.fn(),
}));

vi.mock("@/app/components/new-task-wizard-provider", () => ({
  useOptionalNewTaskWizard: () => null,
}));

vi.mock("@/lib/clients/core.browser.client", () => {
  const clients = {
    CoreApiRequestError: class extends Error {},
    coreClient: {
      getHistory: async () => ({ data: [], meta: { nextCursor: null } }),
      listTaskSchedules: async () => ({ data: [] }),
      listChatPeople: listChatPeopleMock,
    },
  };
  return { ...clients, getNetworkCoreClient: () => clients.coreClient };
});

vi.mock("@/lib/utils/file-search.client", () => ({
  EMPTY_FILE_FILTERS: {},
  fetchFileSearchPage: async () => ({ items: [] }),
  fetchWorkspaceLabels: async () => [],
}));

vi.mock("@/lib/services/contacts.client", () => ({
  contactsService: { list: async () => ({ contacts: [] }) },
}));

vi.mock("@/lib/utils/datetime.client", () => ({
  useLocalizedDateTime: () => ({ formatDateWithYear: () => "2026-01-01" }),
}));

vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useScopeProjects: () => ({ rows: [] }),
}));

vi.mock("@/components/chat/use-live-chat-rooms", () => ({
  useLiveChatRoomsRead: () => ({ rooms: [], failed: false }),
}));

import { HistorySearchDialog } from "@/app/components/history-search-dialog";

const labels = {
  dialogTitle: "Search",
  dialogDescription: "Search everything",
  searchPlaceholder: "Search...",
  empty: "No results found",
  loading: "Loading...",
  error: "Failed",
  created: "Created",
  filesGroup: "Files",
  filesSeeAll: "See all files",
  tasksSeeAll: (query: string) => `Search tasks and results for ${query}`,
  filesFilenameMatch: "Filename match",
  peopleGroup: "People",
  eventsGroup: "Events",
  eventAllDay: "All day",
  copyEmail: (email: string) => `Copy ${email}`,
  emailCopied: "Email copied",
  emailCopyFailed: "Failed to copy email",
  mentionInTask: (name: string) => `Mention ${name} in a new task`,
  tagsGroup: "Tags",
  tagTasksGroup: (name: string) => `Tasks tagged ${name}`,
  tagsError: "Couldn't load tags",
  tagTasksError: "Couldn't load these tasks",
  projectsGroup: "Projects",
  channelsGroup: "Channels",
  schedulesGroup: "Schedules",
  coworkersGroup: "Coworkers",
  newTask: "New task",
  teammatesGroup: "Teammates",
  message: "Message",
  messageFailed: (name: string) => `Couldn't open a chat with ${name}`,
  messageOpening: (name: string) => `Opening a chat with ${name}…`,
};

const ada = {
  id: "u-1",
  name: "Ada Lovelace",
  email: "ada@acme.test",
  image: null,
};
const bob = {
  id: "u-2",
  name: "Bob Stone",
  email: "bob@acme.test",
  image: null,
};

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let lastClient: QueryClient;

let replaceDialog: (workspaceId: string) => void;

function renderDialog(onOpenChange = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
    },
  });
  lastClient = client;
  // As the provider: a new workspace keys a fresh dialog.
  const tree = (workspaceId: string) => (
    <QueryClientProvider client={client}>
      <HistorySearchDialog
        key={workspaceId}
        open
        onOpenChange={onOpenChange}
        activeOrganizationId={workspaceId}
        currentUserId="user-me"
        labels={labels}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(tree("org-1"));
  replaceDialog = (workspaceId) => rerender(tree(workspaceId));
  return onOpenChange;
}

describe("HistorySearchDialog Teammates group", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listChatPeopleMock.mockResolvedValue({ data: [ada, bob], meta: {} });
  });

  it("lists teammates whose name or email matches", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada@");

    expect(await screen.findByText("Teammates")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Ada Lovelace/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Bob Stone")).not.toBeInTheDocument();
  });

  it("hides a placeholder .invalid address and never matches it", async () => {
    const cy = {
      id: "u-3",
      name: "Cy Jones",
      email: "user-01a24abe@example.invalid",
      image: null,
    };
    listChatPeopleMock.mockResolvedValue({ data: [cy], meta: {} });
    const user = userEvent.setup();
    renderDialog();
    const input = screen.getByPlaceholderText("Search...");

    await user.type(input, "cy");
    const option = await screen.findByRole("option", { name: /Cy Jones/ });
    expect(option).not.toHaveTextContent("example.invalid");

    await user.clear(input);
    await user.type(input, "user-01a");
    await screen.findByText(/Search tasks and results for/);
    expect(screen.queryByText("Cy Jones")).not.toBeInTheDocument();
  });

  it("reads every page of people", async () => {
    listChatPeopleMock
      .mockResolvedValueOnce({
        data: [ada],
        meta: { pagination: { nextCursor: "u-1" } },
      })
      .mockResolvedValueOnce({ data: [bob], meta: {} });
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "bob");

    expect(
      await screen.findByRole("option", { name: /Bob Stone/ }),
    ).toBeInTheDocument();
    expect(listChatPeopleMock).toHaveBeenLastCalledWith({
      cursor: "u-1",
      limit: 100,
    });
  });

  it("opens the Direct message with the picked teammate", async () => {
    createDirectRoomMock.mockResolvedValue({ ok: true, value: { id: "r-9" } });
    const user = userEvent.setup();
    const onOpenChange = renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace.*Message/ }),
    );

    expect(createDirectRoomMock).toHaveBeenCalledWith({ memberUserId: "u-1" });
    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/chat/rooms/r-9"),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps Search open and says so when the chat cannot open", async () => {
    createDirectRoomMock.mockResolvedValue({
      ok: false,
      error: { message: "nope" },
    });
    const user = userEvent.setup();
    const onOpenChange = renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace/ }),
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Couldn't open a chat with Ada Lovelace",
      ),
    );
    expect(pushMock).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("says the read failed, not No results, when people fail to load", async () => {
    listChatPeopleMock.mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Failed"),
    );
  });

  it("opens the Direct message with Enter on the highlighted teammate", async () => {
    createDirectRoomMock.mockResolvedValue({ ok: true, value: { id: "r-9" } });
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await screen.findByRole("option", { name: /Ada Lovelace/ });
    await user.keyboard("{Enter}");

    expect(createDirectRoomMock).toHaveBeenCalledWith({ memberUserId: "u-1" });
    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/chat/rooms/r-9"),
    );
  });

  it("says the chat is opening and holds the teammate rows until Core answers", async () => {
    const answer = deferred();
    createDirectRoomMock.mockReturnValue(answer.promise);
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "a");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace/ }),
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Opening a chat with Ada Lovelace…",
    );
    expect(
      screen.getByRole("option", { name: /Ada Lovelace/ }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: /Bob Stone/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("option", { name: /Bob Stone/ }));
    expect(createDirectRoomMock).toHaveBeenCalledTimes(1);

    answer.resolve({ ok: true, value: { id: "r-9" } });
    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/chat/rooms/r-9"),
    );
  });

  it("never sends the reader to the chat after they dismissed Search", async () => {
    const answer = deferred();
    createDirectRoomMock.mockReturnValue(answer.promise);
    const user = userEvent.setup();
    const onOpenChange = renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace/ }),
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);

    await act(async () => {
      answer.resolve({ ok: true, value: { id: "r-9" } });
      await answer.promise;
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("keeps a newer pick when the chat answers late", async () => {
    const answer = deferred();
    createDirectRoomMock.mockReturnValue(answer.promise);
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace/ }),
    );
    await user.click(
      await screen.findByRole("option", {
        name: /Search tasks and results for ada/,
      }),
    );
    expect(pushMock).toHaveBeenCalledWith("/tasks?q=ada");

    await act(async () => {
      answer.resolve({ ok: true, value: { id: "r-9" } });
      await answer.promise;
    });
    expect(pushMock).toHaveBeenCalledTimes(1);
  });

  it("never sends the reader to the chat after the dialog was replaced", async () => {
    const answer = deferred();
    createDirectRoomMock.mockReturnValue(answer.promise);
    const user = userEvent.setup();
    const onOpenChange = renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await user.click(
      await screen.findByRole("option", { name: /Ada Lovelace/ }),
    );
    replaceDialog("org-2");

    await act(async () => {
      answer.resolve({ ok: true, value: { id: "r-9" } });
      await answer.promise;
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("keys the people read by the signed-in reader", async () => {
    const user = userEvent.setup();
    renderDialog();
    const client = () => lastClient;
    await user.type(screen.getByPlaceholderText("Search..."), "ada");
    await screen.findByRole("option", { name: /Ada Lovelace/ });

    const keys = client()
      .getQueryCache()
      .getAll()
      .map((query) => JSON.stringify(query.queryKey));
    expect(
      keys.some((key) => key.includes("people") && key.includes("user-me")),
    ).toBe(true);
  });
});
