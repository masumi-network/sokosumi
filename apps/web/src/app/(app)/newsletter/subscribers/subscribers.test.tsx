import {
  type NewsletterSubscriber,
  type NewsletterSubscriberList,
  NewsletterSubscriberSource,
  NewsletterSubscriberStatus,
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

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  import: vi.fn(),
  status: vi.fn(),
  remove: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  url: vi.fn(),
}));
vi.mock("@/lib/actions/newsletter/subscribers", () => ({
  addNewsletterSubscriber: mocks.add,
  importNewsletterSubscribers: mocks.import,
  changeNewsletterSubscriberStatus: mocks.status,
  removeNewsletterSubscriber: mocks.remove,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success },
}));

import { Subscribers } from "./subscribers";

const PERSON: NewsletterSubscriber = {
  id: "s1",
  newsletterId: "n1",
  email: "ada@example.com",
  name: "Ada",
  contact: null,
  status: NewsletterSubscriberStatus.ACTIVE,
  source: NewsletterSubscriberSource.MANUAL,
  createdAt: new Date("2026-10-01T12:00:00Z"),
  consentAt: new Date("2026-10-01T12:00:00Z"),
  confirmedAt: null,
  unsubscribedAt: null,
  bouncedAt: null,
};
const DATA: NewsletterSubscriberList = {
  subscribers: [PERSON],
  counts: { ACTIVE: 12, PENDING: 2, UNSUBSCRIBED: 3, BOUNCED: 1 },
};
const PAGINATION: PaginationMetadata = {
  cursor: null,
  nextCursor: "s2",
  limit: 25,
  total: 18,
};
const EMPTY: NewsletterSubscriberList = {
  subscribers: [],
  counts: { ACTIVE: 0, PENDING: 0, UNSUBSCRIBED: 0, BOUNCED: 0 },
};
const COPY = en.App.Projects.Newsletter.Subscribers;

function renderSubscribers({
  data = DATA,
  pagination = PAGINATION,
  searchParams = "",
  locale = "en",
}: {
  data?: NewsletterSubscriberList;
  pagination?: PaginationMetadata;
  searchParams?: string;
  locale?: "en" | "de" | "es";
} = {}) {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={{ en, de, es }[locale]}
      timeZone="UTC"
    >
      <NuqsTestingAdapter
        searchParams={searchParams}
        onUrlUpdate={mocks.url}
        hasMemory
      >
        <Subscribers
          projectId="p1"
          newsletterName="Weekly"
          contactListId="list1"
          data={data}
          pagination={pagination}
        />
      </NuqsTestingAdapter>
    </NextIntlClientProvider>,
  );
}

async function openAdd() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: COPY.add }));
  return { user, dialog: within(screen.getByRole("dialog")) };
}

async function openImport() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: COPY.import }));
  return { user, dialog: within(screen.getByRole("dialog")) };
}

function chooseCsv(
  dialog: ReturnType<typeof within>,
  name = "subscribers.csv",
  size?: number,
) {
  const file = new File(["email,name\nnew@example.com,New"], name, {
    type: "text/csv",
  });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  fireEvent.change(dialog.getByLabelText(COPY.Import.file), {
    target: { files: [file] },
  });
  return file;
}

async function confirmConsent(
  user: ReturnType<typeof userEvent.setup>,
  dialog: ReturnType<typeof within>,
) {
  await user.click(dialog.getByRole("radio", { name: COPY.Consent.CONFIRMED }));
  await user.click(
    dialog.getByRole("checkbox", { name: COPY.Consent.confirm }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.add.mockResolvedValue({ ok: true, value: PERSON });
  mocks.import.mockResolvedValue({
    ok: true,
    value: {
      imported: 1,
      skippedExisting: 0,
      skippedUnsubscribed: 0,
      skippedBounced: 0,
      pendingConfirmation: 0,
      invalid: [],
    },
  });
  mocks.status.mockResolvedValue({ ok: true, value: PERSON });
  mocks.remove.mockResolvedValue({ ok: true, value: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("newsletter subscribers", () => {
  it.each(["en", "de", "es"] as const)(
    "labels subscriber card metadata in %s",
    (locale) => {
      const copy = { en, de, es }[locale].App.Projects.Newsletter.Subscribers;
      const email = `${"long-address".repeat(6)}@example.com`;
      renderSubscribers({
        locale,
        data: { ...DATA, subscribers: [{ ...PERSON, email }] },
      });
      const card = within(
        within(screen.getByRole("list", { name: copy.title })).getByRole(
          "listitem",
        ),
      );
      expect(card.getByRole("heading", { name: email })).toBeInTheDocument();
      expect(card.getByText(copy.statuses.ACTIVE)).toBeInTheDocument();
      expect(card.getByText(copy.columns.source).tagName).toBe("DT");
      expect(card.getByText(copy.sources.MANUAL).tagName).toBe("DD");
      expect(card.getByText(copy.columns.subscribedAt).tagName).toBe("DT");
      expect(
        card.getByText(copy.columns.subscribedAt).nextElementSibling,
      ).toHaveTextContent("2026");
    },
  );

  it("keeps a zero-result card and filter recovery when the audience exists", () => {
    renderSubscribers({
      data: { ...DATA, subscribers: [] },
      searchParams: "?search=missing",
    });
    const cards = within(screen.getByRole("list", { name: COPY.title }));
    expect(cards.getByText("No matching subscribers")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY.clearFilters }),
    ).toBeEnabled();
  });
  it.each([
    NewsletterSubscriberStatus.UNSUBSCRIBED,
    NewsletterSubscriberStatus.BOUNCED,
  ])(
    "preserves suppression by offering no reactivation or removal for %s",
    (status) => {
      renderSubscribers({
        data: {
          ...DATA,
          subscribers: [{ ...PERSON, status }],
        },
      });
      expect(
        screen.queryByRole("button", {
          name: `Manage subscriber ${PERSON.email}`,
        }),
      ).not.toBeInTheDocument();
      expect(mocks.status).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("shows counts and all three empty-state entry actions", () => {
    renderSubscribers({ data: EMPTY });
    expect(
      screen.getByRole("heading", { name: COPY.emptyTitle }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: COPY.add })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY.import }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: COPY.fromContacts }),
    ).toBeInTheDocument();
    expect(screen.getByText(COPY.emptyDescription)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("uses the shared table with translated columns, status, source and date", () => {
    renderSubscribers();
    const table = within(screen.getByRole("table"));
    for (const label of Object.values(COPY.columns))
      expect(
        table.getByRole("columnheader", { name: label }),
      ).toBeInTheDocument();
    expect(table.getByText(PERSON.email)).toBeInTheDocument();
    expect(table.getByText(COPY.statuses.ACTIVE)).toBeInTheDocument();
    expect(table.getByText(COPY.sources.MANUAL)).toBeInTheDocument();
    expect(table.getByText("Oct 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("18 matching subscribers")).toBeInTheDocument();
  });

  it("searches as the reader types and resets the cursor", async () => {
    const user = userEvent.setup();
    renderSubscribers({ searchParams: "?cursor=s1&status=ACTIVE" });
    const searchbox = screen.getByRole("searchbox");
    await user.type(searchbox, "example.com");
    expect(searchbox).toHaveValue("example.com");
    await waitFor(() => expect(mocks.url).toHaveBeenCalledTimes(1));
    const params: URLSearchParams = mocks.url.mock.lastCall?.[0].searchParams;
    expect(params.get("search")).toBe("example.com");
    expect(params.get("status")).toBe("ACTIVE");
    expect(params.has("cursor")).toBe(false);
  });

  it("cancels a pending debounced search when a competing action runs", async () => {
    vi.useFakeTimers();
    renderSubscribers({ searchParams: "?cursor=s1&status=ACTIVE" });
    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "ada" } });
    expect(searchbox).toHaveValue("ada");
    expect(mocks.url).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: COPY.nextPage }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.url).toHaveBeenCalledTimes(1);
    expect(mocks.url.mock.lastCall?.[0].searchParams.get("cursor")).toBe("s2");
    expect(mocks.url.mock.lastCall?.[0].searchParams.has("search")).toBe(false);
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
    renderSubscribers({ searchParams: "?cursor=s1&status=ACTIVE" });
    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "ada" } });
    expect(searchbox).toHaveValue("ada");
    expect(mocks.url).not.toHaveBeenCalled();

    window.history.replaceState(null, "", "#section");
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

  it("cancels a pending debounced search on project change, external status change, and Activity hide", async () => {
    vi.useFakeTimers();
    const tree = (
      projectId: string,
      searchParams: string,
      mode: "visible" | "hidden" = "visible",
    ) => (
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <NuqsTestingAdapter
          searchParams={searchParams}
          onUrlUpdate={mocks.url}
          hasMemory
        >
          <Activity mode={mode}>
            <Subscribers
              projectId={projectId}
              newsletterName="Weekly"
              contactListId="list1"
              data={DATA}
              pagination={PAGINATION}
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

    const { rerender } = render(tree("p1", "?status=ACTIVE"));
    const searchbox = screen.getByRole("searchbox");
    fireEvent.change(searchbox, { target: { value: "old project" } });
    expect(searchbox).toHaveValue("old project");

    rerender(tree("p2", "?status=ACTIVE"));
    expect(searchbox).toHaveValue("");
    await advanceDebounce();
    expect(mocks.url).not.toHaveBeenCalled();

    fireEvent.change(searchbox, { target: { value: "old status" } });
    expect(searchbox).toHaveValue("old status");
    rerender(tree("p2", "?status=PENDING"));
    expect(searchbox).toHaveValue("");
    await advanceDebounce();
    expect(mocks.url).not.toHaveBeenCalled();

    fireEvent.change(searchbox, { target: { value: "while visible" } });
    rerender(tree("p2", "?status=PENDING", "hidden"));
    await advanceDebounce();
    rerender(tree("p2", "?status=PENDING", "visible"));
    await advanceDebounce();
    expect(mocks.url).not.toHaveBeenCalled();
  });

  it("links the subscriber's current contact name and the newsletter's list to Contacts", () => {
    renderSubscribers({
      data: {
        ...DATA,
        subscribers: [
          {
            ...PERSON,
            name: "Old name",
            contact: { id: "c1", name: "Ada Lovelace" },
          },
        ],
      },
    });
    for (const surface of [
      screen.getByRole("table"),
      screen.getByRole("list", { name: COPY.title }),
    ]) {
      expect(
        within(surface).getByRole("link", { name: "Ada Lovelace" }),
      ).toHaveAttribute("href", "/contacts?contact=c1");
    }
    expect(
      screen.getByRole("link", { name: COPY.openContactList }),
    ).toHaveAttribute("href", "/contacts?list=list1");
    expect(screen.queryByText("Old name")).not.toBeInTheDocument();
  });

  it("keeps names without a contact as plain text", () => {
    renderSubscribers();
    expect(
      within(screen.getByRole("list", { name: COPY.title })).getByText("Ada"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ada" })).not.toBeInTheDocument();
  });

  it("asks a manual subscriber to confirm and reports the pending state", async () => {
    mocks.add.mockResolvedValue({
      ok: true,
      value: { ...PERSON, status: "PENDING" },
    });
    renderSubscribers();
    const { user, dialog } = await openAdd();
    await user.type(dialog.getByLabelText(COPY.Add.email), PERSON.email);
    await user.click(dialog.getByRole("radio", { name: COPY.Consent.ASK }));
    expect(dialog.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    await waitFor(() =>
      expect(mocks.add).toHaveBeenCalledWith({
        projectId: "p1",
        values: {
          email: PERSON.email,
          name: "",
          consent: "ASK",
          consentConfirmed: false,
        },
      }),
    );
    expect(mocks.success).toHaveBeenCalledWith(COPY.Add.pendingConfirmation);
  });

  it("passes ASK for a CSV without claiming prior consent", async () => {
    renderSubscribers();
    const { user, dialog } = await openImport();
    chooseCsv(dialog);
    await user.click(dialog.getByRole("radio", { name: COPY.Consent.ASK }));
    await user.click(dialog.getByRole("button", { name: COPY.import }));
    await waitFor(() => expect(mocks.import).toHaveBeenCalled());
    const values: FormData = mocks.import.mock.lastCall?.[0].values;
    expect(values.get("consent")).toBe("ASK");
    expect(values.get("consentConfirmed")).toBe("false");
  });

  it("filters status and resets pagination", async () => {
    const user = userEvent.setup();
    renderSubscribers({ searchParams: "?search=example&cursor=s1" });
    await user.click(screen.getByRole("combobox", { name: COPY.filterStatus }));
    await user.click(
      screen.getByRole("option", { name: COPY.statuses.BOUNCED }),
    );
    await waitFor(() => expect(mocks.url).toHaveBeenCalled());
    const params: URLSearchParams = mocks.url.mock.lastCall?.[0].searchParams;
    expect(params.get("status")).toBe("BOUNCED");
    expect(params.get("search")).toBe("example");
    expect(params.has("cursor")).toBe(false);
  });

  it("paginates with Core’s cursor", async () => {
    const user = userEvent.setup();
    renderSubscribers();
    expect(screen.getByRole("button", { name: COPY.firstPage })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: COPY.nextPage }));
    await waitFor(() => expect(mocks.url).toHaveBeenCalled());
    expect(mocks.url.mock.lastCall?.[0].searchParams.get("cursor")).toBe("s2");
  });

  it("returns to the first page while retaining filters", async () => {
    const user = userEvent.setup();
    renderSubscribers({
      pagination: { ...PAGINATION, cursor: "s1" },
      searchParams: "?cursor=s1&status=ACTIVE",
    });
    await user.click(screen.getByRole("button", { name: COPY.firstPage }));
    await waitFor(() => expect(mocks.url).toHaveBeenCalled());
    expect(mocks.url.mock.lastCall?.[0].searchParams.has("cursor")).toBe(false);
    expect(mocks.url.mock.lastCall?.[0].searchParams.get("status")).toBe(
      "ACTIVE",
    );
  });

  it("allows clearing an empty filter result and returning from a stale cursor", async () => {
    const user = userEvent.setup();
    renderSubscribers({
      data: { ...DATA, subscribers: [] },
      pagination: { ...PAGINATION, cursor: "s1", nextCursor: null, total: 0 },
      searchParams: "?search=missing&status=ACTIVE&cursor=s1",
    });
    expect(screen.getByRole("button", { name: COPY.nextPage })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: COPY.clearFilters }));
    await waitFor(() => expect(mocks.url).toHaveBeenCalled());
    expect(mocks.url.mock.lastCall?.[0].queryString).toBe("");
  });

  it("validates consent before adding, then adds without a second page render", async () => {
    renderSubscribers({ data: EMPTY });
    const { user, dialog } = await openAdd();
    await user.type(dialog.getByLabelText(COPY.Add.email), "new@example.com");
    expect(dialog.getByRole("button", { name: COPY.add })).toBeDisabled();
    expect(
      dialog.queryByRole("radio", { checked: true }),
    ).not.toBeInTheDocument();
    await user.click(
      dialog.getByRole("radio", { name: COPY.Consent.CONFIRMED }),
    );
    expect(dialog.getByRole("button", { name: COPY.add })).toBeDisabled();
    expect(mocks.add).not.toHaveBeenCalled();
    await user.click(
      dialog.getByRole("checkbox", { name: COPY.Consent.confirm }),
    );
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    await waitFor(() =>
      expect(mocks.add).toHaveBeenCalledWith({
        projectId: "p1",
        values: {
          email: "new@example.com",
          name: "",
          consent: "CONFIRMED",
          consentConfirmed: true,
        },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("keeps duplicate errors inline and retains the typed subscriber", async () => {
    mocks.add.mockResolvedValue({
      ok: false,
      error: {
        message: COPY.Add.duplicate,
        fieldErrors: { email: [COPY.Add.duplicate] },
      },
    });
    renderSubscribers();
    const { user, dialog } = await openAdd();
    await user.type(dialog.getByLabelText(COPY.Add.email), PERSON.email);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    expect(await dialog.findByText(COPY.Add.duplicate)).toBeInTheDocument();
    expect(dialog.getByLabelText(COPY.Add.email)).toHaveValue(PERSON.email);
    expect(dialog.getByLabelText(COPY.Add.email)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("blocks duplicate submissions and dismissal while adding, then restores focus", async () => {
    const deferred = Promise.withResolvers<{
      ok: true;
      value: NewsletterSubscriber;
    }>();
    mocks.add.mockReturnValue(deferred.promise);
    renderSubscribers();
    const { user, dialog } = await openAdd();
    await user.type(dialog.getByLabelText(COPY.Add.email), PERSON.email);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    expect(dialog.getByRole("button", { name: COPY.add })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(dialog.getByRole("button", { name: COPY.cancel })).toBeDisabled();
    expect(dialog.getByLabelText(COPY.Add.email)).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await act(async () => deferred.resolve({ ok: true, value: PERSON }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: COPY.add })).toHaveFocus(),
    );
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it("keeps a rejected add open for retry", async () => {
    mocks.add.mockRejectedValue(new Error("Network"));
    renderSubscribers();
    const { user, dialog } = await openAdd();
    await user.type(dialog.getByLabelText(COPY.Add.email), PERSON.email);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.add }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(COPY.Add.error);
  });

  it.each([
    ["wrong.txt", 1, COPY.Import.fileType],
    ["large.csv", 5_000_001, COPY.Import.fileSize],
  ])(
    "rejects invalid file %s before importing",
    async (name, size, message) => {
      renderSubscribers();
      const { dialog } = await openImport();
      chooseCsv(dialog, name, size);
      expect(dialog.getByText(message)).toBeInTheDocument();
      expect(mocks.import).not.toHaveBeenCalled();
    },
  );

  it("requires an explicit import consent choice and confirmation", async () => {
    renderSubscribers();
    const { user, dialog } = await openImport();
    chooseCsv(dialog);
    expect(
      dialog.queryByRole("radio", { checked: true }),
    ).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: COPY.import })).toBeDisabled();
    await user.click(
      dialog.getByRole("radio", { name: COPY.Consent.CONFIRMED }),
    );
    expect(dialog.getByRole("button", { name: COPY.import })).toBeDisabled();
    expect(mocks.import).not.toHaveBeenCalled();
    await user.click(
      dialog.getByRole("checkbox", { name: COPY.Consent.confirm }),
    );
    expect(dialog.getByRole("button", { name: COPY.import })).toBeEnabled();
  });

  it("requires a CSV file after choosing consent", async () => {
    renderSubscribers();
    const { user, dialog } = await openImport();
    await user.click(dialog.getByRole("radio", { name: COPY.Consent.ASK }));
    await user.click(dialog.getByRole("button", { name: COPY.import }));
    expect(dialog.getByText(COPY.Import.fileRequired)).toBeInTheDocument();
    expect(mocks.import).not.toHaveBeenCalled();
  });

  it("reads CSV text in the browser and shows import, duplicate and invalid-row results", async () => {
    mocks.import.mockResolvedValue({
      ok: true,
      value: {
        imported: 3,
        skippedExisting: 2,
        skippedUnsubscribed: 1,
        skippedBounced: 1,
        pendingConfirmation: 0,
        invalid: [
          ...Array.from({ length: 7 }, (_, i) => ({
            row: i + 4,
            value: `invalid-${i}`,
          })),
          { row: 11, value: " " },
        ],
      },
    });
    renderSubscribers();
    const { user, dialog } = await openImport();
    const file = chooseCsv(dialog, "subscribers.csv", 5_000_000);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.import }));
    await waitFor(() => expect(mocks.import).toHaveBeenCalled());
    const values: FormData = mocks.import.mock.lastCall?.[0].values;
    const csv = values.get("csv");
    expect(csv).toBeInstanceOf(Blob);
    expect(csv instanceof Blob && (await csv.text())).toBe(await file.text());
    expect(values.get("consent")).toBe("CONFIRMED");
    expect(values.get("consentConfirmed")).toBe("true");
    expect(await dialog.findByText("Row 4: invalid-0")).toBeInTheDocument();
    expect(dialog.getByText("Row 10: invalid-6")).toBeInTheDocument();
    expect(dialog.getByText("Row 11: no email")).toBeInTheDocument();
    const invalidRows = dialog.getByRole("list", {
      name: COPY.Import.result.invalid,
    });
    expect(invalidRows).toHaveAttribute("tabindex", "0");
    expect(within(invalidRows).getAllByRole("listitem")).toHaveLength(8);
    for (const label of Object.values(COPY.Import.result))
      expect(dialog.getByText(label)).toBeInTheDocument();
    expect(
      dialog
        .getAllByText(COPY.Import.doneDescription)
        .filter((node) => !node.closest(".sr-only")),
    ).toHaveLength(1);
    expect(mocks.refresh).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: COPY.done }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("retains the import file when Core rejects it", async () => {
    mocks.import.mockResolvedValue({
      ok: false,
      error: { message: COPY.Import.invalidCsv },
    });
    renderSubscribers();
    const { user, dialog } = await openImport();
    chooseCsv(dialog);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.import }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      COPY.Import.invalidCsv,
    );
    expect(dialog.getByText("subscribers.csv")).toBeInTheDocument();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(["read", "request"])(
    "handles an import %s failure without losing the file",
    async (failure) => {
      renderSubscribers();
      const { user, dialog } = await openImport();
      const file = chooseCsv(dialog);
      if (failure === "read")
        vi.spyOn(file, "text").mockRejectedValue(new Error("Unreadable"));
      else mocks.import.mockRejectedValue(new Error("Network"));
      await confirmConsent(user, dialog);
      await user.click(dialog.getByRole("button", { name: COPY.import }));
      expect(await dialog.findByRole("alert")).toHaveTextContent(
        COPY.Import.error,
      );
      expect(dialog.getByText(file.name)).toBeInTheDocument();
      expect(mocks.refresh).not.toHaveBeenCalled();
      if (failure === "read") expect(mocks.import).not.toHaveBeenCalled();
    },
  );

  it("keeps the import dialog open while running and restores focus when done", async () => {
    const deferred = Promise.withResolvers<{
      ok: true;
      value: {
        imported: number;
        skippedExisting: number;
        skippedUnsubscribed: number;
        skippedBounced: number;
        pendingConfirmation: number;
        invalid: [];
      };
    }>();
    mocks.import.mockReturnValue(deferred.promise);
    renderSubscribers();
    const { user, dialog } = await openImport();
    chooseCsv(dialog);
    await confirmConsent(user, dialog);
    await user.click(dialog.getByRole("button", { name: COPY.import }));
    expect(dialog.getByRole("button", { name: COPY.import })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(dialog.getByLabelText(COPY.Import.file)).toBeDisabled();
    expect(dialog.getByRole("button", { name: COPY.cancel })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await act(async () =>
      deferred.resolve({
        ok: true,
        value: {
          imported: 1,
          skippedExisting: 0,
          skippedUnsubscribed: 0,
          skippedBounced: 0,
          pendingConfirmation: 0,
          invalid: [],
        },
      }),
    );
    await user.click(dialog.getByRole("button", { name: COPY.done }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: COPY.import })).toHaveFocus(),
    );
  });

  it.each(["list", "table"] as const)(
    "unsubscribes an active subscriber from the %s",
    async (surface) => {
      const user = userEvent.setup();
      renderSubscribers({
        data: { ...DATA, subscribers: [PERSON] },
      });
      await user.click(
        within(
          screen.getByRole(
            surface,
            surface === "list" ? { name: COPY.title } : undefined,
          ),
        ).getByRole("button", { name: `Manage subscriber ${PERSON.email}` }),
      );
      await user.click(
        screen.getByRole("menuitem", { name: COPY.unsubscribe }),
      );
      const dialog = within(screen.getByRole("alertdialog"));
      expect(
        dialog.getByText(
          COPY.Unsubscribe.description.replace("{email}", PERSON.email),
        ),
      ).toBeInTheDocument();
      expect(mocks.status).not.toHaveBeenCalled();
      await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      expect(mocks.status).toHaveBeenCalledWith({
        projectId: "p1",
        subscriberId: PERSON.id,
        status: NewsletterSubscriberStatus.UNSUBSCRIBED,
      });
      expect(mocks.refresh).not.toHaveBeenCalled();
    },
  );

  it("leaves the subscriber untouched when unsubscribe is cancelled", async () => {
    const user = userEvent.setup();
    renderSubscribers();
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: COPY.unsubscribe }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: COPY.cancel,
      }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("blocks dismissal and duplicate requests while unsubscribing", async () => {
    const deferred = Promise.withResolvers<{
      ok: true;
      value: NewsletterSubscriber;
    }>();
    mocks.status.mockReturnValue(deferred.promise);
    const user = userEvent.setup();
    renderSubscribers();
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: COPY.unsubscribe }));
    const dialog = within(screen.getByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
    expect(dialog.getByRole("button", { name: COPY.cancel })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(mocks.status).toHaveBeenCalledTimes(1);
    await act(async () => deferred.resolve({ ok: true, value: PERSON }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
  });

  it("offers removal only for a pending subscriber", async () => {
    const user = userEvent.setup();
    renderSubscribers({
      data: {
        ...DATA,
        subscribers: [
          { ...PERSON, status: NewsletterSubscriberStatus.PENDING },
        ],
      },
    });
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    expect(
      screen.getByRole("menuitem", { name: COPY.remove }),
    ).toBeInTheDocument();
  });

  it.each([
    NewsletterSubscriberStatus.UNSUBSCRIBED,
    NewsletterSubscriberStatus.BOUNCED,
  ])("offers no reactivation or removal for %s", (status) => {
    renderSubscribers({
      data: { ...DATA, subscribers: [{ ...PERSON, status }] },
    });
    expect(
      screen.queryByRole("button", {
        name: `Manage subscriber ${PERSON.email}`,
      }),
    ).not.toBeInTheDocument();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("keeps stale status errors in the dialog without claiming success", async () => {
    mocks.status.mockResolvedValue({
      ok: false,
      error: { message: COPY.transitionError },
    });
    const user = userEvent.setup();
    renderSubscribers();
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: COPY.unsubscribe }));
    const dialog = within(screen.getByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      COPY.transitionError,
    );
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("keeps a rejected unsubscribe open for retry", async () => {
    mocks.status.mockRejectedValueOnce(new Error("Network"));
    const user = userEvent.setup();
    renderSubscribers();
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: COPY.unsubscribe }));
    const dialog = within(screen.getByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      COPY.updateError,
    );
    await user.click(dialog.getByRole("button", { name: COPY.unsubscribe }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(mocks.status).toHaveBeenCalledTimes(2);
  });

  it("confirms removal, keeps failures visible, and allows retry", async () => {
    mocks.remove.mockResolvedValueOnce({
      ok: false,
      error: { message: COPY.Remove.error },
    });
    const user = userEvent.setup();
    renderSubscribers();
    await user.click(
      within(screen.getByRole("list", { name: COPY.title })).getByRole(
        "button",
        { name: `Manage subscriber ${PERSON.email}` },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: COPY.remove }));
    const dialog = within(screen.getByRole("alertdialog"));
    expect(
      dialog.getByText(
        COPY.Remove.description.replace("{email}", PERSON.email),
      ),
    ).toBeInTheDocument();
    expect(mocks.remove).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: COPY.remove }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      COPY.Remove.error,
    );
    await user.click(dialog.getByRole("button", { name: COPY.remove }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(mocks.remove).toHaveBeenCalledWith({
      projectId: "p1",
      subscriberId: PERSON.id,
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(["de", "es"] as const)(
    "renders subscriber statuses and sources in %s",
    (locale) => {
      const copy = { de, es }[locale].App.Projects.Newsletter.Subscribers;
      const statuses = Object.values(NewsletterSubscriberStatus);
      const sources = Object.values(NewsletterSubscriberSource);
      renderSubscribers({
        locale,
        data: {
          ...DATA,
          subscribers: sources.map((source, i) => ({
            ...PERSON,
            id: `s${i}`,
            status: statuses[i % statuses.length],
            source,
          })),
        },
      });
      const table = within(screen.getByRole("table"));
      for (const status of statuses)
        expect(
          table.getAllByText(copy.statuses[status]).length,
        ).toBeGreaterThan(0);
      for (const source of sources)
        expect(table.getByText(copy.sources[source])).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: copy.add }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: copy.import }),
      ).toBeInTheDocument();
    },
  );
});
