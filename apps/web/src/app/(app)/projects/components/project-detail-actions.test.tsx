import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectDetailActions } from "@/app/projects/components/project-detail-actions";

const {
  closeProjectMock,
  refreshMock,
  toastErrorMock,
  toastSuccessMock,
  hideProjectActionMock,
  showProjectActionMock,
  pinProjectActionMock,
  getProjectShareActionMock,
  shareProjectActionMock,
  stopProjectShareActionMock,
} = vi.hoisted(() => ({
  getProjectShareActionMock: vi.fn(),
  shareProjectActionMock: vi.fn(),
  stopProjectShareActionMock: vi.fn(),
  closeProjectMock: vi.fn(),
  refreshMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  hideProjectActionMock: vi.fn(),
  showProjectActionMock: vi.fn(),
  pinProjectActionMock: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: refreshMock,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
    success: toastSuccessMock,
  },
}));

vi.mock("@/lib/actions/project/action", () => ({
  closeProject: closeProjectMock,
}));

vi.mock("@/app/projects/actions", () => ({
  hideProjectAction: hideProjectActionMock,
  showProjectAction: showProjectActionMock,
  pinProjectAction: pinProjectActionMock,
  getProjectShareAction: getProjectShareActionMock,
  shareProjectAction: shareProjectActionMock,
  stopProjectShareAction: stopProjectShareActionMock,
}));

const LABELS = {
  moreActions: "More actions",
  edit: "Edit",
  close: "Close project",
  hide: {
    hide: "Hide project",
    show: "Show project",
    hidden: "Project hidden",
    undo: "Undo",
    hideError: "Could not hide",
    showError: "Could not show",
  },
  closeDialog: {
    title: "Close project?",
    description: "Scheduled work will be resolved before closing.",
    reasonLabel: "Reason (optional)",
    reasonPlaceholder: "Why is this project closing?",
    confirm: "Close project",
    cancel: "Keep project open",
    success: "Project close started",
    error: "Unable to close project",
  },
};

describe("ProjectDetailActions", () => {
  beforeEach(() => {
    closeProjectMock.mockReset();
    refreshMock.mockReset();
    toastErrorMock.mockReset();
    toastSuccessMock.mockReset();
    hideProjectActionMock.mockReset();
    showProjectActionMock.mockReset();
    pinProjectActionMock.mockReset();
  });

  it("hides the project with an Undo that shows and re-Pins it", async () => {
    const user = userEvent.setup();
    hideProjectActionMock.mockResolvedValue({ unpinned: true });
    showProjectActionMock.mockResolvedValue({});
    pinProjectActionMock.mockResolvedValue({});
    render(<ProjectDetailActions projectId="project-1" labels={LABELS} />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Hide project" }));

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalled());
    expect(hideProjectActionMock).toHaveBeenCalledWith({
      projectId: "project-1",
    });
    // The Hide action revalidates; a refresh on top is a second page render.
    expect(refreshMock).not.toHaveBeenCalled();
    const [message, options] = toastSuccessMock.mock.calls[0];
    expect(message).toBe("Project hidden");
    expect(options.action.label).toBe("Undo");

    options.action.onClick();

    await waitFor(() =>
      expect(pinProjectActionMock).toHaveBeenCalledWith({
        projectId: "project-1",
      }),
    );
    expect(showProjectActionMock).toHaveBeenCalledWith({
      projectId: "project-1",
    });
  });

  it("says so when the Hide fails, and offers no Undo", async () => {
    const user = userEvent.setup();
    hideProjectActionMock.mockRejectedValue(new Error("down"));
    render(<ProjectDetailActions projectId="project-1" labels={LABELS} />);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Hide project" }));

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("Could not hide"),
    );
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("leaves Edit out when given no Edit label, as a project card does", async () => {
    const user = userEvent.setup();
    const { edit: _edit, ...cardLabels } = LABELS;
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={cardLabels}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Hide project", "Close project"]);
  });

  it("offers Show, not Hide, for a project the reader has Hidden", async () => {
    const user = userEvent.setup();
    showProjectActionMock.mockResolvedValue({});
    render(
      <ProjectDetailActions projectId="project-1" isHidden labels={LABELS} />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(
      screen.queryByRole("menuitem", { name: "Hide project" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Show project" }));

    await waitFor(() =>
      expect(showProjectActionMock).toHaveBeenCalledWith({
        projectId: "project-1",
      }),
    );
    // Let the answered write finish before looking for a refresh.
    await act(async () => {});
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("exposes project actions only inside the overflow menu", async () => {
    const user = userEvent.setup();

    render(<ProjectDetailActions projectId="project-1" labels={LABELS} />);

    expect(
      screen.queryByRole("link", { name: "Edit" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Close project" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions" }));

    const editLink = screen.getByRole("menuitem", { name: "Edit" });
    expect(editLink).toHaveAttribute("href", "/projects/project-1/edit");
    expect(
      screen.queryByRole("menuitem", { name: "Delete" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    [false, ["Edit", "Hide project", "Close project"]],
    [true, ["Hide project"]],
  ])(
    "offers Edit and Close only off a CMO Project (readOnly %s)",
    async (readOnly, items) => {
      const user = userEvent.setup();
      render(
        <ProjectDetailActions
          projectId="project-1"
          projectRevision={3}
          readOnly={readOnly}
          labels={LABELS}
        />,
      );

      await user.click(screen.getByRole("button", { name: "More actions" }));

      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(items);
    },
  );

  it("starts a revision-safe close from a destructive confirmation", async () => {
    const user = userEvent.setup();
    closeProjectMock.mockResolvedValue({});
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    expect(
      screen.getByRole("alertdialog", { name: "Close project?" }),
    ).toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
      "Campaign complete",
    );
    await user.click(screen.getByRole("button", { name: "Close project" }));

    expect(closeProjectMock).toHaveBeenCalledWith({
      projectId: "project-1",
      operationId: expect.stringMatching(/[0-9a-f-]{36}/),
      expectedProjectRevision: 3,
      reason: "Campaign complete",
    });
  });

  it("closes the menu behind the confirmation, so keeping the project open leaves no menu behind", async () => {
    const user = userEvent.setup();
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep project open" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus();
  });

  it("does not offer close after closing has started", async () => {
    const user = userEvent.setup();
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={4}
        isClosingOrClosed
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));

    expect(
      screen.queryByRole("menuitem", { name: "Close project" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Delete" }),
    ).not.toBeInTheDocument();
  });

  it("closes an open confirmation when the authoritative project starts closing", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={4}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    rerender(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={5}
        isClosingOrClosed
        labels={LABELS}
      />,
    );

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("reuses an operation ID only when retrying the same close payload", async () => {
    const user = userEvent.setup();
    closeProjectMock.mockRejectedValue(new Error("close failed"));
    const { rerender } = render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    const reason = screen.getByRole("textbox", { name: "Reason (optional)" });
    await user.type(reason, "Campaign complete");
    const closeButton = screen.getByRole("button", { name: "Close project" });

    await user.click(closeButton);
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(1));
    rerender(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={4}
        labels={LABELS}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Close project" }),
      ).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(2));

    const firstOperationId = closeProjectMock.mock.calls[0]?.[0].operationId;
    expect(closeProjectMock.mock.calls[1]?.[0].operationId).toBe(
      firstOperationId,
    );
    expect(closeProjectMock.mock.calls[1]?.[0].expectedProjectRevision).toBe(4);

    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Reason (optional)" }),
      ).toBeEnabled(),
    );
    const updatedReason = screen.getByRole("textbox", {
      name: "Reason (optional)",
    });
    await user.clear(updatedReason);
    await user.type(updatedReason, "Scope changed");
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(3));

    expect(closeProjectMock.mock.calls[2]?.[0].operationId).not.toBe(
      firstOperationId,
    );
    expect(refreshMock).toHaveBeenCalledTimes(3);
    expect(toastErrorMock).toHaveBeenLastCalledWith(LABELS.closeDialog.error, {
      duration: Infinity,
    });
  });

  it("keeps the replay operation ID across closing and reopening the dialog after a failure", async () => {
    const user = userEvent.setup();
    closeProjectMock.mockRejectedValue(new Error("close failed"));
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    await user.type(
      screen.getByRole("textbox", { name: "Reason (optional)" }),
      "Campaign complete",
    );
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(1));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Keep project open" }),
      ).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "Keep project open" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(2));

    expect(closeProjectMock.mock.calls[1]?.[0].operationId).toBe(
      closeProjectMock.mock.calls[0]?.[0].operationId,
    );
  });

  it("clears the replay operation ID when the project transitions through closing or closed", async () => {
    const user = userEvent.setup();
    closeProjectMock.mockRejectedValue(new Error("close failed"));
    const { rerender } = render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(1));

    rerender(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={4}
        isClosingOrClosed
        labels={LABELS}
      />,
    );
    rerender(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={5}
        isClosingOrClosed={false}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));
    await user.click(screen.getByRole("button", { name: "Close project" }));
    await vi.waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(2));

    expect(closeProjectMock.mock.calls[1]?.[0].operationId).not.toBe(
      closeProjectMock.mock.calls[0]?.[0].operationId,
    );
  });

  it("warns how many scheduled posts close will cancel", async () => {
    const user = userEvent.setup();
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={{
          ...LABELS,
          closeDialog: {
            ...LABELS.closeDialog,
            scheduledPostsWarning: "3 scheduled posts will be canceled.",
          },
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "3 scheduled posts will be canceled.",
    );
  });

  it("adds no scheduled-post warning when none will be canceled", async () => {
    const user = userEvent.setup();
    render(
      <ProjectDetailActions
        projectId="project-1"
        projectRevision={3}
        labels={LABELS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Close project" }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.getByText("Scheduled work will be resolved before closing."),
    ).toBeInTheDocument();
  });

  describe("Share with client", () => {
    const SHARE_LABELS = {
      ...LABELS,
      share: { label: "Share with client", readError: "Could not open" },
    };
    const SHARE = {
      id: "share-1",
      token: "token-1",
      allowSearchIndexing: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      projectId: "project-1",
    };

    async function openShare() {
      const user = userEvent.setup();
      render(
        <ProjectDetailActions projectId="project-1" labels={SHARE_LABELS} />,
      );
      await user.click(screen.getByRole("button", { name: "More actions" }));
      await user.click(
        screen.getByRole("menuitem", { name: "Share with client" }),
      );
      return user;
    }

    beforeEach(() => {
      getProjectShareActionMock.mockReset();
      shareProjectActionMock.mockReset();
      stopProjectShareActionMock.mockReset();
    });

    it("says what the client sees before the link exists, then creates it", async () => {
      getProjectShareActionMock.mockResolvedValue(null);
      shareProjectActionMock.mockResolvedValue(SHARE);
      const user = await openShare();

      expect(screen.getByText("sees")).toBeInTheDocument();
      expect(screen.getByText("neverSees")).toBeInTheDocument();
      expect(screen.queryByLabelText("linkLabel")).not.toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: "create" }));

      expect(shareProjectActionMock).toHaveBeenCalledWith({
        projectId: "project-1",
      });
      expect(await screen.findByLabelText("linkLabel")).toHaveValue(
        `${window.location.origin}/share/token-1`,
      );
      // Copy is the next step and takes focus, never Stop sharing.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "copy" })).toHaveFocus(),
      );
    });

    it("stops a link the project already has", async () => {
      getProjectShareActionMock.mockResolvedValue(SHARE);
      stopProjectShareActionMock.mockResolvedValue(undefined);
      const user = await openShare();

      await user.click(await screen.findByRole("button", { name: "stop" }));

      expect(stopProjectShareActionMock).toHaveBeenCalledWith({
        projectId: "project-1",
      });
      await waitFor(() =>
        expect(screen.queryByLabelText("linkLabel")).not.toBeInTheDocument(),
      );
      expect(
        screen.getByRole("button", { name: "create" }),
      ).toBeInTheDocument();
    });

    it("still stops a link after the project closes", async () => {
      getProjectShareActionMock.mockResolvedValue(SHARE);
      stopProjectShareActionMock.mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(
        <ProjectDetailActions
          projectId="project-1"
          labels={SHARE_LABELS}
          isClosingOrClosed
        />,
      );
      await user.click(screen.getByRole("button", { name: "More actions" }));
      await user.click(
        screen.getByRole("menuitem", { name: "Share with client" }),
      );
      await user.click(await screen.findByRole("button", { name: "stop" }));

      expect(stopProjectShareActionMock).toHaveBeenCalledWith({
        projectId: "project-1",
      });
    });

    it("is not offered on a CMO project", async () => {
      const user = userEvent.setup();
      render(
        <ProjectDetailActions
          projectId="project-1"
          labels={SHARE_LABELS}
          readOnly
        />,
      );
      await user.click(screen.getByRole("button", { name: "More actions" }));

      expect(
        screen.queryByRole("menuitem", { name: "Share with client" }),
      ).not.toBeInTheDocument();
    });
  });
});
