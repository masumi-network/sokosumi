import { expectConsole } from "@sokosumi/utils/test-console";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import type { seoTestWorkspace } from "./seo-test-fixture";

// The App Router's `next/dynamic` (the build aliases it; plain Node resolves the Pages Router one).
vi.mock("next/dynamic", async () => {
  const appDynamic = await import("next/dist/shared/lib/app-dynamic");
  return { default: appDynamic.default };
});

const chunk = vi.hoisted(() => ({
  failures: 0,
  loads: 0,
  /** Holds the next successful load until the test lets it land. */
  gate: undefined as Promise<void> | undefined,
}));

beforeEach(() => {
  vi.resetModules();
  chunk.failures = 0;
  chunk.loads = 0;
  chunk.gate = undefined;
  vi.doMock("./seo-workspace", async () => {
    chunk.loads += 1;
    if (chunk.failures > 0) {
      chunk.failures -= 1;
      throw new Error("Failed to load chunk seo-workspace");
    }
    await chunk.gate;
    return { SeoWorkspace: () => <p>Workspace content</p> };
  });
});

afterEach(cleanup);

async function renderEntry() {
  const { LazySeoWorkspace } = await import("./seo-workspace-entry");
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <h1>SEO</h1>
      <LazySeoWorkspace
        workspace={{} as ReturnType<typeof seoTestWorkspace>}
        listProjectId={null}
      />
    </NextIntlClientProvider>,
  );
}

describe("LazySeoWorkspace", () => {
  it("keeps the page when the workspace chunk fails, and loads it again on retry", async () => {
    chunk.failures = 1;
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-workspace-error-boundary]");
    const user = userEvent.setup();
    await renderEntry();

    expect(
      await screen.findByText(messages.Components.DefaultErrorBoundary.error),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "SEO" })).toBeVisible();

    await user.click(
      screen.getByRole("button", {
        name: messages.Components.DefaultErrorBoundary.tryAgain,
      }),
    );

    expect(await screen.findByText("Workspace content")).toBeVisible();
    expect(chunk.loads).toBe(2);
  });

  it("holds the loading shape in the page while a retry loads the workspace", async () => {
    chunk.failures = 1;
    let land = () => {};
    chunk.gate = new Promise<void>((resolve) => {
      land = resolve;
    });
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-workspace-error-boundary]");
    const user = userEvent.setup();
    await renderEntry();

    await user.click(
      await screen.findByRole("button", {
        name: messages.Components.DefaultErrorBoundary.tryAgain,
      }),
    );

    expect(
      screen.getByRole("status", { name: messages.App.Seo.loading }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "SEO" })).toBeVisible();

    land();
    expect(await screen.findByText("Workspace content")).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("loads the workspace afresh when it mounts again after a failure", async () => {
    chunk.failures = 1;
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-workspace-error-boundary]");
    const first = await renderEntry();
    expect(
      await screen.findByText(messages.Components.DefaultErrorBoundary.error),
    ).toBeVisible();
    first.unmount();

    // The next Audit opened in the same page session.
    await renderEntry();

    expect(await screen.findByText("Workspace content")).toBeVisible();
    expect(chunk.loads).toBe(2);
  });

  it("swallows a failed speculative load", async () => {
    chunk.failures = 1;
    const { loadSeoWorkspace } = await import("./seo-workspace-entry");

    await expect(loadSeoWorkspace()).resolves.toBeUndefined();
    expect(chunk.loads).toBe(1);
  });
});
