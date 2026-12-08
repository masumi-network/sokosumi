import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { render } from "ink";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { CmoHarness } from "../src/harness/engine.js";
import { CmoTuiApp } from "../src/tui/app.js";

const SECRET = "cmo_agent_s3cret";

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

it("never shows or keeps a /login secret: live input, transcript and history", async () => {
  const executeInput = vi.fn(async (_line: string) => {
    throw new Error("Sign-in failed.");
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
  stdout.on("data", (chunk) => {
    output += String(chunk);
  });

  const instance = render(createElement(CmoTuiApp, { harness, cwd: "." }), {
    debug: true,
    stdin,
    stdout,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  });
  try {
    await settle();
    for (const line of [`/login --token=${SECRET}`, `/login ${SECRET}`]) {
      for (const char of line) stdin.write(char);
      await settle();
      expect(output).toContain("/login [redacted]");
      stdin.write("\r");
      await settle();
    }
    expect(executeInput.mock.calls.map(([line]) => line)).toEqual([
      `/login --token=${SECRET}`,
      `/login ${SECRET}`,
    ]);
    expect(output).toContain("Sign-in failed.");

    stdin.write("\u001B[A");
    await settle();
    stdin.write("\r");
    await settle();
    expect(executeInput).toHaveBeenCalledTimes(2);
    expect(output).not.toContain("s3cret");
  } finally {
    instance.unmount();
    instance.cleanup();
  }
});

it("keeps the token out of /login errors and rejects unknown arguments", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cmo-cli-login-"));
  try {
    const harness = await CmoHarness.create({
      cwd: dir,
      configStore: { configPath: join(dir, "config.json") },
      fetchImpl: (async () =>
        new Response(`invalid token ${SECRET}`, {
          status: 401,
        })) as unknown as typeof fetch,
    });

    const failure = harness.executeInput(`/login --token ${SECRET}`);
    await expect(failure).rejects.toThrow("[redacted]");
    await expect(failure).rejects.not.toThrow(SECRET);

    await expect(harness.executeInput(`/login ${SECRET}`)).rejects.toThrow(
      "Usage: /login [--token <token>]",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
