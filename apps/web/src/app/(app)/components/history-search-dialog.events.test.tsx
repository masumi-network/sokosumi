import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  searchCalendarEventsMock,
  listContactsMock,
  getHistoryMock,
  pushMock,
  openNewTaskWizardMock,
  toastSuccessMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  searchCalendarEventsMock: vi.fn(),
  listContactsMock: vi.fn(),
  getHistoryMock: vi.fn(),
  pushMock: vi.fn(),
  openNewTaskWizardMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccessMock, error: toastErrorMock },
}));

vi.mock("@/app/components/new-task-wizard-provider", () => ({
  useOptionalNewTaskWizard: () => ({
    openNewTaskWizard: openNewTaskWizardMock,
  }),
}));

// Projects and Channels read the session and rooms; covered in go-to tests.
// Here they answer at once with nothing, so only this file's groups count.
vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useScopeProjects: () => ({ rows: [] }),
}));
vi.mock("@/components/chat/use-live-chat-rooms", () => ({
  useLiveChatRoomsRead: () => ({ rooms: [], failed: false }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/lib/clients/core.browser.client", () => {
  const clients = {
    coreClient: {
      getHistory: getHistoryMock,
      searchCalendarEvents: searchCalendarEventsMock,
      listChatPeople: async () => ({ data: [], meta: {} }),
      listTaskSchedules: async () => ({ data: [] }),
      getTaskScheduleAssignees: async () => ({
        data: { coworkers: [], sokoBot: null },
      }),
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
  contactsService: { list: listContactsMock },
}));

vi.mock("@/lib/schedules/timezones", () => ({
  getDefaultTimezone: () => "Europe/Zurich",
}));

vi.mock("@/lib/utils/datetime.client", () => ({
  useLocalizedDateTime: () => ({
    formatDateWithYear: () => "2026-01-01",
    locale: "en-US",
  }),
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

function meeting(
  id: string,
  title: string,
  scheduledAt: string,
  allDay = false,
) {
  return {
    kind: "meeting",
    id: `meeting:00000000-0000-4000-8000-000000000000:${id}`,
    scheduledAt: new Date(scheduledAt),
    endsAt: null,
    allDay,
    connectionId: "00000000-0000-4000-8000-000000000000",
    provider: "sokosumi",
    eventId: id,
    busy: false,
    eventType: "meeting",
    workingLocation: null,
    title,
    own: true,
    visibility: "BUSY",
    location: null,
    guests: [],
    description: null,
    link: null,
    joinUrl: null,
    person: null,
    sourceId: "workspace:w",
    sourceProjectId: null,
    sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
    sourceType: "WORKSPACE",
  };
}

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <HistorySearchDialog
        open
        onOpenChange={vi.fn()}
        activeOrganizationId="org-1"
        currentUserId="user-me"
        labels={labels}
      />
    </QueryClientProvider>,
  );
}

describe("HistorySearchDialog Events group", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getHistoryMock.mockResolvedValue({ data: [], meta: { nextCursor: null } });
    listContactsMock.mockResolvedValue({ contacts: [] });
  });

  it("lists the viewer's matching events and opens the picked one on its day", async () => {
    searchCalendarEventsMock.mockResolvedValue({
      data: [
        // 23:30 UTC is already the next day in Zurich.
        meeting("evt-1", "Board review", "2026-12-09T23:30:00.000Z"),
        meeting("evt-2", "Board offsite", "2026-12-12T00:00:00.000Z", true),
      ],
    });
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "board");

    expect(await screen.findByText("Events")).toBeInTheDocument();
    expect(searchCalendarEventsMock).toHaveBeenLastCalledWith({
      q: "board",
      limit: 5,
    });
    expect(screen.getByText("Thu, Dec 10, 12:30 AM")).toBeInTheDocument();
    expect(screen.getByText("Sat, Dec 12 · All day")).toBeInTheDocument();

    await user.click(screen.getByText("Board review"));
    expect(pushMock).toHaveBeenCalledWith(
      "/calendar?date=2026-12-10&view=week&entry=meeting%3A00000000-0000-4000-8000-000000000000%3Aevt-1",
    );
  });

  it("hides the group when the search fails", async () => {
    searchCalendarEventsMock.mockRejectedValue(new Error("503"));
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByPlaceholderText("Search..."), "board");

    await waitFor(() => expect(searchCalendarEventsMock).toHaveBeenCalled());
    expect(
      await screen.findByRole("option", {
        name: "Search tasks and results for board",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Events")).not.toBeInTheDocument();
  });
});
