import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectForm } from "@/app/projects/components/project-form";
import { updateProject } from "@/lib/actions/project/action";

const toastErrorMock = vi.fn();

vi.mock("@/lib/actions/project/action", () => ({
  updateProject: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => {
    return (key: string, values?: Record<string, unknown>) => {
      if (key === "label") return "Briefing";
      if (key === "placeholder") return "Briefing";
      if (key === "wordCount") return `${values?.count ?? 0} words`;
      if (key === "Wizard.name.identifierLabel") return "Identifier";
      if (key === "Wizard.name.identifierHint")
        return `Hint ${values?.example}`;
      if (key === "Wizard.name.identifierInvalid") return "Identifier invalid";
      if (key === "Wizard.name.identifierTaken") return "Identifier taken";
      if (key.startsWith("chips.")) return key.slice("chips.".length);
      return key;
    };
  },
}));

const baseLabels = {
  name: "Project name",
  namePlaceholder: "Name",
  submit: "Save project",
  error: "Project could not be saved",
};

const onSuccess = vi.fn();

function renderForm(identifier?: string) {
  render(
    <ProjectForm
      projectId="project-1"
      labels={baseLabels}
      initialValues={{ name: "Old name", identifier }}
      onSuccess={onSuccess}
    />,
  );
}

describe("ProjectForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requires a non-blank name before submitting", async () => {
    const user = userEvent.setup();
    renderForm();

    const input = screen.getByLabelText("Project name");
    const submitButton = screen.getByRole("button", { name: "Save project" });
    await user.clear(input);
    await user.type(input, "   ");
    expect(submitButton).toBeDisabled();

    await user.type(input, "Launch plan");
    expect(submitButton).toBeEnabled();
  });

  it("submits normalized edit values through updateProject", async () => {
    const user = userEvent.setup();
    const updateProjectMock = vi.mocked(updateProject);
    updateProjectMock.mockResolvedValue({
      ok: true,
      value: { projectId: "project-1" },
    });

    render(
      <ProjectForm
        projectId="project-1"
        labels={baseLabels}
        initialValues={{
          name: "Old name",
          briefing: "Old briefing",
        }}
        onSuccess={onSuccess}
      />,
    );

    await user.clear(screen.getByLabelText("Project name"));
    await user.type(screen.getByLabelText("Project name"), " Updated name ");
    await user.clear(screen.getByLabelText("Briefing"));
    await user.type(screen.getByLabelText("Briefing"), "   ");
    await user.click(screen.getByRole("button", { name: "Save project" }));

    await waitFor(() => {
      expect(updateProjectMock).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "Updated name",
        briefing: null,
        websiteUrl: null,
      });
    });
    expect(onSuccess).toHaveBeenCalled();
  });

  it("uppercases and sanitizes the identifier as you type", async () => {
    const user = userEvent.setup();
    renderForm();

    const input = screen.getByLabelText("Identifier");
    expect(input).toHaveAttribute("maxlength", "7");
    await user.type(input, "web-app_12345");

    expect(input).toHaveValue("WEBAPP1");
  });

  it("shows the current valid identifier in the helper text", async () => {
    const user = userEvent.setup();
    renderForm();

    expect(screen.getByText("Hint SOK-123")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Identifier"), "web");
    expect(screen.getByText("Hint WEB-123")).toBeInTheDocument();
  });

  it("flags an invalid identifier and blocks submit", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByLabelText("Project name"), "Launch plan");
    await user.type(screen.getByLabelText("Identifier"), "1a");

    expect(screen.getByText("Identifier invalid")).toBeInTheDocument();
    expect(screen.getByLabelText("Identifier")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("button", { name: "Save project" })).toBeDisabled();
  });

  it("omits the identifier from the payload when left empty", async () => {
    const user = userEvent.setup();
    const updateProjectMock = vi.mocked(updateProject);
    updateProjectMock.mockResolvedValue({
      ok: true,
      value: { projectId: "project-1" },
    });
    renderForm();

    await user.click(screen.getByRole("button", { name: "Save project" }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalled());
    expect(updateProjectMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "identifier",
    );
  });

  it("sends a typed identifier", async () => {
    const user = userEvent.setup();
    const updateProjectMock = vi.mocked(updateProject);
    updateProjectMock.mockResolvedValue({
      ok: true,
      value: { projectId: "project-1" },
    });
    renderForm();

    await user.type(screen.getByLabelText("Identifier"), "lp");
    await user.click(screen.getByRole("button", { name: "Save project" }));

    await waitFor(() =>
      expect(updateProjectMock).toHaveBeenCalledWith(
        expect.objectContaining({ identifier: "LP" }),
      ),
    );
  });

  it("prefills the identifier on edit and requires it", async () => {
    const user = userEvent.setup();
    render(
      <ProjectForm
        projectId="project-1"
        labels={baseLabels}
        initialValues={{ name: "Old name", identifier: "OLD" }}
        onSuccess={onSuccess}
      />,
    );

    const input = screen.getByLabelText("Identifier");
    expect(input).toHaveValue("OLD");
    expect(screen.getByRole("button", { name: "Save project" })).toBeEnabled();

    await user.clear(input);
    expect(screen.getByRole("button", { name: "Save project" })).toBeDisabled();
  });

  it("shows a taken identifier on the field instead of a toast, and clears it on edit", async () => {
    const user = userEvent.setup();
    vi.mocked(updateProject).mockResolvedValue({
      ok: false,
      error: { kind: "identifier_taken" },
    });
    render(
      <ProjectForm
        projectId="project-1"
        labels={baseLabels}
        initialValues={{ name: "Old name", identifier: "OLD" }}
        onSuccess={onSuccess}
      />,
    );

    await user.type(screen.getByLabelText("Identifier"), "1");
    await user.click(screen.getByRole("button", { name: "Save project" }));

    expect(await screen.findByText("Identifier taken")).toBeInTheDocument();
    expect(screen.getByLabelText("Identifier")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Identifier"), "2");
    expect(screen.queryByText("Identifier taken")).not.toBeInTheDocument();
  });

  it("does not treat identifier_invalid as a taken identifier", async () => {
    const user = userEvent.setup();
    vi.mocked(updateProject).mockResolvedValue({
      ok: false,
      error: { kind: "identifier_invalid" },
    });
    render(
      <ProjectForm
        projectId="project-1"
        labels={baseLabels}
        initialValues={{ name: "Old name", identifier: "OLD" }}
        onSuccess={onSuccess}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save project" }));

    expect(screen.queryByText("Identifier taken")).not.toBeInTheDocument();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
