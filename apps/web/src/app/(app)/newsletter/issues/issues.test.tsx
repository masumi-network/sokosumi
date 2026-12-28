import {
  type NewsletterIssue,
  NewsletterIssueStatus,
  NewsletterTemplate,
  type PaginationMetadata,
} from "@sokosumi/core-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEnvPublicConfig } from "@/config/env.public";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import es from "@/messages/es.json";
import { NEWSLETTER_ISSUE, NEWSLETTER_PROJECT_ID } from "@/test/newsletter";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  change: vi.fn(),
  remove: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  url: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/lib/actions/newsletter/issues", () => ({
  createNewsletterIssue: mocks.create,
  deleteNewsletterIssue: mocks.remove,
}));

vi.mock("@/lib/actions/newsletter/issue-lifecycle", () => ({
  changeNewsletterIssue: mocks.change,
}));

import { Issues } from "./issues";

const PAGINATION: PaginationMetadata = {
  cursor: null,
  nextCursor: null,
  total: 1,
  limit: 25,
};
const COPY = en.App.Projects.Newsletter.Issues;
function renderIssues(
  issues: NewsletterIssue[] = [NEWSLETTER_ISSUE],
  pagination = PAGINATION,
  locale: "en" | "de" | "es" = "en",
  searchParams = "",
) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={{ en, de, es }[locale]}
      timeZone="UTC"
      formats={{
        dateTime: { dateTime: { dateStyle: "medium", timeStyle: "short" } },
      }}
    >
      <NuqsTestingAdapter
        searchParams={searchParams}
        onUrlUpdate={mocks.url}
        hasMemory
      >
        <Issues
          title="Newsletter"
          projectId={NEWSLETTER_PROJECT_ID}
          issues={issues}
          pagination={pagination}
          activeSubscribers={3}
        />
      </NuqsTestingAdapter>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockResolvedValue({ ok: true, value: NEWSLETTER_ISSUE });
  mocks.remove.mockResolvedValue({ ok: true, value: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("newsletter issues list", () => {
  it.each([{ issues: [] }, { issues: [NEWSLETTER_ISSUE] }])(
    "offers Write it for me with empty and populated lists: %#",
    ({ issues }) => {
      renderIssues(issues);
      expect(
        screen.getByRole("button", { name: COPY.Ai.action }),
      ).toBeInTheDocument();
    },
  );
  it("names an emptied later page, and does not call it a search without hits", () => {
    renderIssues(
      [],
      { ...PAGINATION, total: 25, cursor: "c1" },
      "en",
      "?cursor=c1",
    );
    expect(screen.getByText(COPY.emptyPageTitle)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY.firstPage }),
    ).toBeInTheDocument();
    expect(screen.queryByText(en.App.PageSearch.noMatches)).toBeNull();
  });
  it("shows all translated statuses, delivery dates, editor links, and deletion only for drafts", () => {
    renderIssues(
      Object.values(NewsletterIssueStatus).map((status, index) => ({
        ...NEWSLETTER_ISSUE,
        id: `${index}`,
        status,
        scheduledAt:
          status === "SCHEDULED" ? new Date("2026-11-01T10:00:00Z") : null,
        sentAt: status === "SENT" ? new Date("2026-10-22T10:00:00Z") : null,
      })),
    );
    for (const label of Object.values(COPY.statuses))
      expect(screen.getByText(label)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: COPY.Delete.action }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("link", { name: NEWSLETTER_ISSUE.subject })[0],
    ).toHaveAttribute(
      "href",
      `/newsletter/issues/0?projectId=${NEWSLETTER_PROJECT_ID}`,
    );
    // The date has its own column; a narrow list repeats it below the title.
    expect(
      screen.getAllByText(/Scheduled for Nov 1, 2026/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/Sent Oct 22, 2026/).length).toBeGreaterThan(0);
    for (const [status, action] of Object.entries(COPY.nextActions)) {
      if (status !== "APPROVED")
        expect(screen.getByRole("link", { name: action })).toBeInTheDocument();
    }
    expect(
      screen.queryByRole("button", { name: COPY.Lifecycle.sendNow }),
    ).not.toBeInTheDocument();
  });

  it("offers scheduling only when approval has an approver and timestamp", () => {
    renderIssues([
      {
        ...NEWSLETTER_ISSUE,
        id: "approved",
        status: "NEEDS_APPROVAL",
        approvedAt: new Date(),
        approvedByUserId: "user_1",
      },
      {
        ...NEWSLETTER_ISSUE,
        id: "unapproved",
        status: "NEEDS_APPROVAL",
        approvedAt: new Date(),
        approvedByUserId: null,
      },
    ]);
    expect(
      screen.getByRole("link", { name: COPY.nextActions.APPROVED }),
    ).toHaveAttribute(
      "href",
      `/newsletter/issues/approved?projectId=${NEWSLETTER_PROJECT_ID}`,
    );
    expect(
      screen.getByRole("link", { name: COPY.nextActions.NEEDS_APPROVAL }),
    ).toHaveAttribute(
      "href",
      `/newsletter/issues/unapproved?projectId=${NEWSLETTER_PROJECT_ID}`,
    );
  });

  it.each(["en", "de", "es"] as const)(
    "shows failed and partial delivery explanations in %s",
    (locale) => {
      renderIssues(
        [
          {
            ...NEWSLETTER_ISSUE,
            id: "failed",
            status: "FAILED",
            lastError: "Provider unavailable",
          },
          {
            ...NEWSLETTER_ISSUE,
            id: "partial",
            status: "SENT",
            lastError: "2 newsletter sends failed",
          },
        ],
        PAGINATION,
        locale,
      );
      const copy = { en, de, es }[locale].App.Projects.Newsletter.Issues;
      expect(screen.getByText(copy.Delivery.partial)).toBeInTheDocument();
      expect(screen.queryByText(copy.statuses.SENT)).not.toBeInTheDocument();
      expect(screen.getByText(/Provider unavailable/)).toBeInTheDocument();
      expect(screen.getByText(/2 newsletter sends failed/)).toBeInTheDocument();
      expect(screen.getByText(copy.Delivery.partialHelp)).toBeInTheDocument();
      expect(screen.getByText(copy.Delivery.failedHelp)).toBeInTheDocument();
      expect(
        screen.getAllByRole("link", { name: copy.Delivery.reviewSettings }),
      ).toHaveLength(2);
    },
  );

  it.each(Object.values(NewsletterTemplate))(
    "creates a %s issue from the empty state and opens its editor",
    async (template) => {
      const user = userEvent.setup();
      renderIssues([], { ...PAGINATION, total: 0 });
      expect(screen.getByText(COPY.emptyTitle)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: COPY.newIssue }));
      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", {
          name: new RegExp(`^${COPY.Templates[template].title} `),
        }),
      );
      await waitFor(() =>
        expect(mocks.push).toHaveBeenCalledWith(
          `/newsletter/issues/${NEWSLETTER_ISSUE.id}?projectId=${NEWSLETTER_PROJECT_ID}`,
        ),
      );
      expect(mocks.create).toHaveBeenCalledWith({
        projectId: NEWSLETTER_PROJECT_ID,
        values: expect.objectContaining({
          template,
          subject: COPY.Templates.subject,
          content: expect.any(Array),
        }),
      });
    },
  );

  it.each(["en", "de", "es"] as const)(
    "starts blank with the TEXT contract in %s",
    async (locale) => {
      const user = userEvent.setup();
      const copy = { en, de, es }[locale].App.Projects.Newsletter.Issues;
      renderIssues([], { ...PAGINATION, total: 0 }, locale);
      await user.click(screen.getByRole("button", { name: copy.newIssue }));
      await user.click(
        screen.getByRole("button", { name: copy.Templates.blank }),
      );
      expect(mocks.create).toHaveBeenCalledWith({
        projectId: NEWSLETTER_PROJECT_ID,
        values: {
          template: NewsletterTemplate.TEXT,
          subject: copy.Templates.subject,
          content: [],
        },
      });
      expect(mocks.push).toHaveBeenCalledWith(
        `/newsletter/issues/${NEWSLETTER_ISSUE.id}?projectId=${NEWSLETTER_PROJECT_ID}`,
      );
    },
  );

  it("keeps a failed blank issue creation open for retry", async () => {
    const user = userEvent.setup();
    mocks.create.mockRejectedValueOnce(new Error("Network"));
    renderIssues();
    await user.click(screen.getByRole("button", { name: COPY.newIssue }));
    await user.click(
      screen.getByRole("button", { name: COPY.Templates.blank }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      COPY.createError,
    );
    expect(mocks.push).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: COPY.Templates.blank }),
    );
    expect(mocks.push).toHaveBeenCalled();
  });

  it("keeps template selection open when creation fails", async () => {
    const user = userEvent.setup();
    mocks.create.mockResolvedValue({
      ok: false,
      error: { message: COPY.createError },
    });
    renderIssues();
    await user.click(screen.getByRole("button", { name: COPY.newIssue }));
    await user.click(screen.getByRole("button", { name: /^Text / }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      COPY.createError,
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("requires confirmation to delete a draft and preserves a failed dialog for retry", async () => {
    const user = userEvent.setup();
    renderIssues();
    await user.click(screen.getByRole("button", { name: COPY.Delete.action }));
    expect(mocks.remove).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(NEWSLETTER_ISSUE.subject);
    mocks.remove.mockResolvedValueOnce({
      ok: false,
      error: { message: COPY.Delete.error },
    });
    await user.click(
      within(dialog).getByRole("button", { name: COPY.Delete.action }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      COPY.Delete.error,
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: COPY.Delete.action }),
    );
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(2));
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenLastCalledWith({
      projectId: NEWSLETTER_PROJECT_ID,
      issueId: NEWSLETTER_ISSUE.id,
    });
  });

  it("uses cursor pagination", async () => {
    const user = userEvent.setup();
    renderIssues([NEWSLETTER_ISSUE], {
      ...PAGINATION,
      nextCursor: NEWSLETTER_ISSUE.id,
      total: 30,
    });
    await user.click(screen.getByRole("button", { name: COPY.nextPage }));
    await waitFor(() =>
      expect(mocks.url).toHaveBeenCalledWith(
        expect.objectContaining({
          queryString: `?cursor=${NEWSLETTER_ISSUE.id}`,
        }),
      ),
    );
  });

  it("searches as the reader types and resets the cursor in one URL update", async () => {
    const user = userEvent.setup();
    renderIssues([NEWSLETTER_ISSUE], PAGINATION, "en", "?cursor=i1");
    const searchbox = screen.getByRole("searchbox");
    await user.type(searchbox, "launch");
    expect(searchbox).toHaveValue("launch");
    await waitFor(() => expect(mocks.url).toHaveBeenCalledTimes(1));
    const params: URLSearchParams = mocks.url.mock.lastCall?.[0].searchParams;
    expect(params.get("q")).toBe("launch");
    expect(params.has("cursor")).toBe(false);
  });

  it("offers no search while the project has no issues", () => {
    renderIssues([], { ...PAGINATION, total: 0 });
    expect(screen.getByText(COPY.emptyTitle)).toBeInTheDocument();
    expect(screen.getByText(COPY.emptyDescription)).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("switches to search-mode UI immediately while typing", () => {
    vi.useFakeTimers();
    renderIssues();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "no such subject" },
    });
    expect(mocks.url).not.toHaveBeenCalled();
    expect(screen.queryByText(COPY.emptyTitle)).not.toBeInTheDocument();
    expect(screen.queryByText(COPY.emptyDescription)).not.toBeInTheDocument();
    expect(screen.getByText(en.App.PageSearch.noMatches)).toBeInTheDocument();
  });

  it("cancels a pending debounced search when a competing action runs", async () => {
    vi.useFakeTimers();
    renderIssues(
      [NEWSLETTER_ISSUE],
      {
        ...PAGINATION,
        nextCursor: NEWSLETTER_ISSUE.id,
        total: 30,
      },
      "en",
      "?cursor=i1",
    );
    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "launch" } });
    expect(searchbox).toHaveValue("launch");
    expect(mocks.url).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: COPY.nextPage }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.url).toHaveBeenCalledTimes(1);
    expect(mocks.url.mock.lastCall?.[0].searchParams.get("cursor")).toBe(
      NEWSLETTER_ISSUE.id,
    );
    expect(mocks.url.mock.lastCall?.[0].searchParams.has("q")).toBe(false);
    expect(searchbox).toHaveValue("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME + 50,
      );
    });
    expect(mocks.url).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending debounced search on Back navigation to the same query values", async () => {
    vi.useFakeTimers();
    renderIssues([NEWSLETTER_ISSUE], PAGINATION, "en", "?cursor=i1");
    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "launch" } });
    expect(searchbox).toHaveValue("launch");
    expect(mocks.url).not.toHaveBeenCalled();

    window.history.replaceState(null, "", "#drafts");
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(searchbox).toHaveValue("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME + 50,
      );
    });
    expect(mocks.url).not.toHaveBeenCalled();
  });

  it("drops pending URL writes after project changes and when Activity hides the list", async () => {
    vi.useFakeTimers();
    const tree = (projectId: string, mode: "visible" | "hidden") => (
      <NextIntlClientProvider
        locale="en"
        messages={en}
        timeZone="UTC"
        formats={{
          dateTime: { dateTime: { dateStyle: "medium", timeStyle: "short" } },
        }}
      >
        <NuqsTestingAdapter onUrlUpdate={mocks.url} hasMemory>
          <Activity mode={mode}>
            <Issues
              title="Newsletter"
              projectId={projectId}
              issues={[NEWSLETTER_ISSUE]}
              pagination={PAGINATION}
              activeSubscribers={0}
            />
          </Activity>
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    );
    const advanceDebounce = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(
          getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME + 50,
        );
      });
    const { rerender } = render(tree(NEWSLETTER_PROJECT_ID, "visible"));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "old project" },
    });
    rerender(tree("another-project", "visible"));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    await advanceDebounce();
    expect(mocks.url).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "while visible" },
    });
    rerender(tree("another-project", "hidden"));
    await advanceDebounce();
    rerender(tree("another-project", "visible"));
    await advanceDebounce();
    expect(mocks.url).not.toHaveBeenCalled();
  });
});
