import { once } from "node:events";
import { PassThrough } from "node:stream";
import { render } from "ink";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { CmoHarness } from "../src/harness/engine.js";
import type { OnboardingOverview } from "../src/onboarding/state.js";
import { CmoOnboardingWizard } from "../src/onboarding/wizard.js";

const PROJECT_ID = "019a0000-0000-7000-8000-000000000042";

const overview: OnboardingOverview = {
  projectId: PROJECT_ID,
  businessName: "Acme",
  websiteUrl: "https://acme.example",
  stage: "researching",
  brandBrainConfirmed: false,
  hasStrategy: false,
  hasApprovedStrategy: false,
  viewerCanApprove: true,
  presenterSet: false,
  subscriptionActive: false,
  billing: { status: "inactive", hasTesterCredits: false },
  activeChannels: [],
};

function statusTool() {
  return vi.fn((name: string) =>
    name === "cuso_wait"
      ? new Promise<never>(() => {})
      : Promise.resolve({
          data: name === "cuso_get_status" ? overview : null,
        }),
  );
}

async function renderWizard(
  harness: CmoHarness,
  initialUrl: string | undefined,
  run: (output: () => string) => Promise<void>,
): Promise<void> {
  const stdin = new PassThrough() as PassThrough & NodeJS.ReadStream;
  Object.assign(stdin, {
    isTTY: true,
    isRaw: false,
    ref: () => stdin,
    unref: () => stdin,
    setRawMode: () => stdin,
  });
  const stdout = new PassThrough() as PassThrough & NodeJS.WriteStream;
  Object.assign(stdout, { isTTY: true, columns: 120, rows: 40 });
  let output = "";
  stdout.on("data", (chunk) => {
    output += String(chunk);
  });

  const instance = render(
    createElement(CmoOnboardingWizard, {
      harness,
      cwd: process.cwd(),
      initialUrl,
      noOpen: true,
    }),
    {
      debug: true,
      stdin,
      stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    },
  );
  try {
    while (!output.includes("Acme · https://acme.example")) {
      await once(stdout, "data");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    await run(() => output);
  } finally {
    instance.unmount();
    instance.cleanup();
  }
}

it("`cmo init <url>` hires once and keeps the new Cuso: the hire's projectId does not sync again", async () => {
  const syncProjects = vi.fn(async () => []);
  const hireBrand = vi.fn(async () => ({
    projectId: PROJECT_ID,
    businessName: "Acme",
  }));
  const harness: CmoHarness = Object.create(CmoHarness.prototype, {
    isAuthenticated: { value: true },
    activeProjectId: { value: undefined },
    syncProjects: { value: syncProjects },
    hireBrand: { value: hireBrand },
    client: { value: { callTool: statusTool() } },
  });

  await renderWizard(harness, "https://acme.example", async (output) => {
    expect(syncProjects).toHaveBeenCalledTimes(1);
    expect(hireBrand).toHaveBeenCalledTimes(1);
    expect(hireBrand).toHaveBeenCalledWith(
      "https://acme.example",
      undefined,
      expect.anything(),
    );
    expect(output().slice(output().lastIndexOf("CMO.XYZ"))).toContain(
      "Acme · https://acme.example",
    );
  });
});

it("opens the Cuso that syncProjects() makes active when none was saved", async () => {
  const callTool = statusTool();
  const harness: CmoHarness = Object.create(CmoHarness.prototype, {
    isAuthenticated: { value: true },
    activeProjectId: { value: undefined, writable: true },
    client: { value: { callTool } },
  });
  // Like the real harness, a sync with no saved project picks the first Cuso.
  const syncProjects = vi.fn(async () => {
    Object.assign(harness, { activeProjectId: PROJECT_ID });
    return [{ projectId: PROJECT_ID, businessName: "Acme" }];
  });
  Object.defineProperty(harness, "syncProjects", { value: syncProjects });

  await renderWizard(harness, undefined, async () => {
    expect(syncProjects).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith("cuso_get_status", {
      projectId: PROJECT_ID,
      section: "overview",
    });
  });
});
