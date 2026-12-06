import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { TestQueryProvider } from "@/test/query-provider";
import { DocumentPage } from "./document-page";

const push = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const invalidateDrive = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, back: vi.fn() }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("./document-editor", () => ({}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/queries/drive", () => ({ invalidateDrive }));
vi.mock("@/hooks/effects/use-document-draft-restore", () => ({
  useDocumentDraftRestore: () => {},
}));
vi.mock("@/app/drive/components/drive-share-dialog", () => ({
  DriveShareDialog: () => null,
}));
vi.mock("@/lib/utils/drive-file-upload.client", async (actual) => ({
  ...(await actual<object>()),
  uploadDriveFile: upload,
}));

const START = /^Start next edition/;

function renderPage(readOnly = false) {
  render(
    <TestQueryProvider>
      <NextIntlClientProvider locale="en" messages={en}>
        <DocumentPage
          id="doc-1"
          organizationId="org-1"
          name="Standup 2026-11-27.md"
          pathname="drive/organizations/org-1/Team/Standup 2026-11-27.md"
          initialText={"- [x] Send deck\n- [ ] Book venue\n"}
          initialEtag="e1"
          readOnly={readOnly}
        />
      </NextIntlClientProvider>
    </TestQueryProvider>,
  );
  return userEvent.setup();
}

async function start(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "More" }));
  await user.click(screen.getByRole("menuitem", { name: START }));
}

beforeEach(() => vi.clearAllMocks());

describe("Start next edition", () => {
  it("copies the Document beside it, dated today, without ticked to-dos", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 4) });
    upload.mockResolvedValueOnce({ resourceId: "doc-2" });
    const user = renderPage();

    await start(user);

    await waitFor(() => expect(push).toHaveBeenCalledWith("/documents/doc-2"));
    const [file, options] = upload.mock.calls[0]!;
    expect(file.name).toBe("Standup 2026-12-04.md");
    expect(await file.text()).toBe("- [ ] Book venue\n");
    expect(options).toMatchObject({
      scope: "org",
      organizationId: "org-1",
      folder: "Team",
    });
    expect(invalidateDrive).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("says before the click that ticked to-dos stay in this edition", async () => {
    const user = renderPage();
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: START }).textContent).toContain(
      "Ticked to-dos stay in this one",
    );
  });

  it("does not open a dead page when the copy has no id yet", async () => {
    upload.mockResolvedValueOnce({ resourceId: undefined });
    const user = renderPage();

    await start(user);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        en.App.Documents.nextEditionNotReady,
      ),
    );
    expect(push).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(invalidateDrive).toHaveBeenCalled();
  });

  it("starts once while a copy is on its way", async () => {
    let finish!: (v: { resourceId: string }) => void;
    upload.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const user = renderPage();

    await start(user);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = screen.getByRole("menuitem", { name: START });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await user.click(item);

    finish({ resourceId: "doc-2" });
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("is not offered on a read-only Document", async () => {
    const user = renderPage(true);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: START })).toBeNull();
  });
});
