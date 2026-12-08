import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { CmoHarness } from "../src/harness/engine.js";
import { CmoTuiApp } from "../src/tui/app.js";

const SECRET = "cmo_agent_s3cret";

it("never shows or keeps a /login secret: live input, transcript and history", async () => {
  const executeInput = vi.fn(async (_line: string) => {
    throw new Error(`Sign-in failed (${executeInput.mock.calls.length}).`);
  });
  const harness: CmoHarness = Object.create(CmoHarness.prototype, {
    isAuthenticated: { value: false },
    activeProjectId: { value: undefined },
    activeBusinessName: { value: undefined },
    mcpUrl: { value: "https://cmo.example/mcp" },
    executeInput: { value: executeInput },
  });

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
  let everything = "";
  stdout.on("data", (chunk) => {
    const text = stripVTControlCharacters(String(chunk));
    output += text;
    everything += text;
  });

  // Signed-out CmoTuiApp auto-launches the onboarding wizard unless disabled.
  const instance = render(
    createElement(CmoTuiApp, { harness, cwd: ".", autoWizard: false }),
    {
      debug: true,
      stdin,
      stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      interactive: true,
    },
  );
  /** Clears the captured frames, acts, then waits for a frame showing `text`. */
  async function step(act: () => void, text: string) {
    output = "";
    act();
    while (!output.includes(text)) await once(stdout, "data");
  }
  const type = (line: string) => () => {
    for (const char of line) stdin.write(char);
  };

  try {
    while (!output.includes("cmo>")) await once(stdout, "data");
    for (const [n, line] of [
      `/login --token=${SECRET}`,
      `  /login ${SECRET}`,
    ].entries()) {
      await step(type(line), "/login [redacted]");
      await step(() => stdin.write("\r"), `Sign-in failed (${n + 1}).`);
    }
    expect(executeInput.mock.calls.map(([line]) => line)).toEqual([
      `/login --token=${SECRET}`,
      `/login ${SECRET}`,
    ]);

    await step(() => {
      stdin.write("\u001B[A");
      stdin.write("x");
    }, "cmo> x ");
    expect(output).not.toContain("cmo> /login");
    expect(everything).not.toContain("s3cret");
  } finally {
    instance.unmount();
    instance.cleanup();
  }
});

it("keeps the saved token out of errors of /login and later requests, and rejects unknown /login arguments", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cmo-cli-login-"));
  const fetchImpl: typeof fetch = async (_url, init) =>
    new Response(`bad ${new Headers(init?.headers).get("authorization")}`, {
      status: 500,
    });
  try {
    const harness = await CmoHarness.create({
      cwd: dir,
      configStore: { configPath: join(dir, "config.json") },
      fetchImpl,
    });

    for (const line of [`/login --token ${SECRET}`, "/plans"]) {
      const failure = harness.executeInput(line);
      await expect(failure).rejects.toThrow("bad Bearer [redacted]");
    }

    for (const line of [`/login ${SECRET}`, `/login\t${SECRET}`]) {
      await expect(harness.executeInput(line)).rejects.toThrow(
        "Usage: /login [--token <token>]",
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
