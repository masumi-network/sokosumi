import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { DocumentPage } from "./document-page";

const push = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, back: vi.fn() }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("./document-editor", () => ({}));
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

function renderPage(readOnly = false) {
  render(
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
    </NextIntlClientProvider>,
  );
  return userEvent.setup();
}

describe("Start next edition", () => {
  it("copies the Document beside it, dated today, without ticked to-dos", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 4) });
    upload.mockResolvedValueOnce({ resourceId: "doc-2" });
    const user = renderPage();

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Start next edition" }),
    );

    await waitFor(() => expect(push).toHaveBeenCalledWith("/documents/doc-2"));
    const [file, options] = upload.mock.calls[0]!;
    expect(file.name).toBe("Standup 2026-12-04.md");
    expect(await file.text()).toBe("- [ ] Book venue\n");
    expect(options).toMatchObject({
      scope: "org",
      organizationId: "org-1",
      folder: "Team",
    });
    vi.useRealTimers();
  });

  it("is not offered on a read-only Document", async () => {
    const user = renderPage(true);
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(
      screen.queryByRole("menuitem", { name: "Start next edition" }),
    ).toBeNull();
  });
});
