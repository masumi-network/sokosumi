import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityProvider } from "./activity-widget";
import { useTrackActivity } from "./use-activity";

const mock = vi.hoisted(() => ({
  organizationId: null as string | null,
  path: "/seo",
  search: "",
  notice: vi.fn(),
  failed: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      session: { activeOrganizationId: mock.organizationId },
      user: { id: "user" },
    },
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mock.path,
  useSearchParams: () => new URLSearchParams(mock.search),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: mock.notice, error: mock.failed },
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? key + JSON.stringify(values) : key,
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
}));
const taskId = "01a28c23-860a-7739-bacf-2e4db9d7a952";
const auditId = "01a2987d-1020-7729-9d5e-e6821b177d71";
const jobId = "01a2987d-1020-7729-9d5e-e6821b177d73";
function Start() {
  const track = useTrackActivity();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          track({ kind: "seo", owner: { kind: "audit", id: auditId }, taskId })
        }
      >
        Start
      </button>
      <button
        type="button"
        onClick={() =>
          track({
            kind: "seo",
            owner: { kind: "audit", id: jobId },
            taskId: jobId,
          })
        }
      >
        Start second
      </button>
      <button
        type="button"
        onClick={() => track({ kind: "studio", projectId: auditId, jobId })}
      >
        Generate
      </button>
    </>
  );
}
function frame() {
  return (
    <ActivityProvider>
      <Start />
    </ActivityProvider>
  );
}
function start() {
  fireEvent.click(screen.getByText("Start"));
}
async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  mock.path = "/seo";
  mock.search = "auditId=" + auditId;
  mock.organizationId = null;
  vi.stubGlobal("fetch", mock.read);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("activity widget", () => {
  it("tracks only the accepted task, once, outside its owner and in the right workspace", async () => {
    const page = render(frame());
    start();
    start();
    expect(screen.queryByRole("link")).toBeNull();
    expect(mock.read).not.toHaveBeenCalled();
    mock.path = "/tasks";
    mock.search = "";
    mock.organizationId = "elsewhere";
    page.rerender(frame());
    expect(screen.queryByRole("link")).toBeNull();
    mock.organizationId = null;
    mock.read.mockResolvedValueOnce(
      Response.json({
        activeCheck: { status: "running", taskId, progress: { percent: 42 } },
      }),
    );
    await act(async () => page.rerender(frame()));
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/seo?auditId=" + auditId,
    );
    expect(screen.getByText("42%")).toBeVisible();
    expect(mock.read).toHaveBeenCalledTimes(1);
    mock.read.mockResolvedValueOnce(
      Response.json({
        activeCheck: { status: "running", taskId, progress: { percent: 13 } },
      }),
    );
    await tick();
    expect(screen.getByText("42%")).toBeVisible();
    mock.read.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(screen.getByText("42%")).toBeVisible();
    mock.read.mockResolvedValueOnce(
      Response.json({
        analyses: [{ taskId: "unrelated", status: "completed" }],
      }),
    );
    await tick();
    expect(mock.notice).not.toHaveBeenCalled();
    expect(mock.failed).not.toHaveBeenCalled();
    mock.read.mockResolvedValueOnce(
      Response.json({ analyses: [{ taskId, status: "completed" }] }),
    );
    await tick();
    expect(screen.queryByRole("link")).toBeNull();
    await tick();
    expect(mock.notice).toHaveBeenCalledTimes(1);
    expect(mock.failed).not.toHaveBeenCalled();
  });
  it("persists an accepted generation through reload and ignores a late completion after dismissal", async () => {
    mock.path = "/studio";
    mock.search = "projectId=" + auditId;
    const page = render(frame());
    fireEvent.click(screen.getByText("Generate"));
    page.unmount();
    mock.path = "/tasks";
    const read = Promise.withResolvers<Response>();
    mock.read.mockReturnValueOnce(read.promise);
    render(frame());
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/studio?projectId=" + auditId,
    );
    fireEvent.click(screen.getByRole("button", { name: /^dismiss/ }));
    await act(async () =>
      read.resolve(
        Response.json({
          jobs: [{ projectId: auditId, id: jobId, status: "SUCCEEDED" }],
        }),
      ),
    );
    expect(mock.notice).not.toHaveBeenCalled();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("tells two jobs of one kind apart by their start, and closes the full list again", async () => {
    mock.path = "/tasks";
    mock.search = "";
    mock.read.mockImplementation(async () => Response.json({}));
    await act(async () => {
      render(frame());
    });
    await act(async () => start());
    await act(async () => {
      vi.setSystemTime(Date.now() + 60_000);
      fireEvent.click(screen.getByText("Start second"));
    });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^more/ }));
    const names = screen
      .getAllByRole("link")
      .map((link) => link.textContent ?? "");
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "less" }));
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
  it("tells two audits of one request apart by their site", async () => {
    mock.path = "/tasks";
    mock.search = "";
    mock.read.mockImplementation(async (path: string) => {
      const first = path.includes(auditId);
      return Response.json({
        pages: [
          { id: "a", url: "https://www.first.example/" },
          { id: "b", url: "https://second.example/shop" },
        ],
        analyses: [
          {
            taskId: first ? taskId : jobId,
            status: "running",
            pageIds: ["a", "b"],
            primaryPageId: first ? "a" : "b",
          },
        ],
      });
    });
    await act(async () => {
      render(frame());
    });
    await act(async () => {
      start();
      fireEvent.click(screen.getByText("Start second"));
    });
    await tick();
    fireEvent.click(screen.getByRole("button", { name: /^more/ }));
    const names = screen
      .getAllByRole("link")
      .map((link) => link.textContent ?? "");
    expect(names[0]).toContain("second.example · ");
    expect(names[1]).toContain("first.example · ");
  });
  it("expires without declaring a failed or successful audit", async () => {
    const page = render(frame());
    start();
    vi.setSystemTime(Date.now() + 4 * 60 * 60 * 1000);
    mock.path = "/tasks";
    mock.search = "";
    page.rerender(frame());
    expect(screen.queryByRole("link")).toBeNull();
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.notice).not.toHaveBeenCalled();
    expect(mock.failed).not.toHaveBeenCalled();
  });
});
