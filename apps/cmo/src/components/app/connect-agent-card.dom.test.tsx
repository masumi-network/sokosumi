// @vitest-environment happy-dom

import { cmoJargonIn } from "@sokosumi/utils";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMO_MCP_ENDPOINT, CMO_MCP_GUIDE_URL } from "../../lib/mcp-connect";
import { ConnectAgentCard, ConnectAgentDialog } from "./connect-agent-card";

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  if (root) {
    await act(() => root?.unmount());
    root = null;
  }
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function renderCard(businessName?: string | null) {
  root = createRoot(host);
  await act(() => {
    root?.render(<ConnectAgentCard businessName={businessName} />);
  });
}

describe("<ConnectAgentCard />", () => {
  it("renders jargon-free copy, endpoint, starter prompt, and guide link", async () => {
    await renderCard("Moss & Kettle");

    const text = host.textContent ?? "";
    expect(text).toContain("Connect your agent");
    expect(text).toContain(CMO_MCP_ENDPOINT);
    expect(text).toContain("Moss & Kettle");
    expect(text).not.toContain("\u2014");
    expect(text).not.toContain("\u2013");
    expect(text.toLowerCase()).not.toContain("sokosumi");
    expect(cmoJargonIn(text)).toEqual([]);

    const guide = host.querySelector<HTMLAnchorElement>(
      `a[href="${CMO_MCP_GUIDE_URL}"]`,
    );
    expect(guide).not.toBeNull();
    expect(guide?.getAttribute("target")).toBe("_blank");
    expect(guide?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("switches client tabs via click and keyboard arrow/home/end navigation", async () => {
    await renderCard("Acme");

    const claudeTab = host.querySelector<HTMLButtonElement>(
      "#mcp-tab-claude-code",
    );
    const cursorTab = host.querySelector<HTMLButtonElement>("#mcp-tab-cursor");
    const otherTab = host.querySelector<HTMLButtonElement>("#mcp-tab-other");
    expect(claudeTab?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".mcp-code")?.textContent).toContain(
      "claude mcp add --transport http cmo-xyz https://mcp.cmo.xyz",
    );

    await act(() => {
      cursorTab?.click();
    });
    expect(cursorTab?.getAttribute("aria-selected")).toBe("true");
    expect(claudeTab?.getAttribute("aria-selected")).toBe("false");
    expect(host.querySelector(".mcp-code")?.textContent).toContain(
      '"mcpServers"',
    );

    await act(() => {
      cursorTab?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(
      host
        .querySelector<HTMLButtonElement>("#mcp-tab-claude-desktop")
        ?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(host.querySelector(".mcp-panel-head .note")?.textContent).toContain(
      "Settings -> Connectors -> Add custom connector",
    );
    expect(host.querySelector(".mcp-code")?.textContent).toBe(CMO_MCP_ENDPOINT);

    await act(() => {
      host
        .querySelector<HTMLButtonElement>("#mcp-tab-claude-desktop")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "End", bubbles: true }),
        );
    });
    expect(otherTab?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".mcp-code")?.textContent).toContain(
      "streamable-http",
    );

    await act(() => {
      otherTab?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect(claudeTab?.getAttribute("aria-selected")).toBe("true");
  });

  it("copies endpoint, snippet, and starter prompt via navigator.clipboard and falls back cleanly", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await renderCard("Acme");

    const buttons = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button"),
    );
    const copyUrlBtn = buttons.find(
      (b) => b.textContent?.trim() === "Copy URL",
    );
    const copyCmdBtn = buttons.find(
      (b) => b.textContent?.trim() === "Copy command",
    );
    const copyPromptBtn = buttons.find(
      (b) => b.textContent?.trim() === "Copy prompt",
    );

    const liveRegion = host.querySelector<HTMLSpanElement>(
      '[aria-live="polite"]',
    );

    await act(async () => {
      copyUrlBtn?.click();
    });
    expect(writeText).toHaveBeenCalledWith(CMO_MCP_ENDPOINT);
    expect(copyUrlBtn?.textContent?.trim()).toBe("Copied");
    expect(liveRegion?.textContent).toBe("Endpoint URL copied.");

    // Clicking another copy button within 2s updates aria-live and restarts the 2s timer.
    await act(() => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      copyCmdBtn?.click();
    });
    expect(writeText).toHaveBeenCalledWith(
      `claude mcp add --transport http cmo-xyz ${CMO_MCP_ENDPOINT}`,
    );
    expect(copyCmdBtn?.textContent?.trim()).toBe("Copied");
    expect(liveRegion?.textContent).toBe("Setup snippet copied.");

    await act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(liveRegion?.textContent).toBe("Setup snippet copied.");

    await act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(copyCmdBtn?.textContent?.trim()).toBe("Copy command");
    expect(liveRegion?.textContent).toBe("");

    // Fallback when navigator.clipboard rejects (including iOS selection range).
    writeText.mockRejectedValueOnce(new Error("clipboard blocked"));
    const execSpy = vi.fn(() => true);
    document.execCommand = execSpy;
    const setSelectionRangeSpy = vi.spyOn(
      HTMLTextAreaElement.prototype,
      "setSelectionRange",
    );
    await act(async () => {
      copyPromptBtn?.click();
    });
    expect(execSpy).toHaveBeenCalledWith("copy");
    expect(setSelectionRangeSpy).toHaveBeenCalledWith(0, expect.any(Number));
    expect(copyPromptBtn?.textContent?.trim()).toBe("Copied");
    expect(liveRegion?.textContent).toBe("Starter prompt copied.");
    setSelectionRangeSpy.mockRestore();

    // Unmounting with an active timeout cleans up cleanly.
    await act(async () => {
      await root?.unmount();
      root = null;
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses a generic starter prompt when businessName is empty", async () => {
    await renderCard(null);
    expect(host.querySelector(".mcp-prompt-text")?.textContent).toBe(
      "Check my Cuso status, show what is scheduled this week, and tell me what needs my approval.",
    );
  });

  it("opens ConnectAgentDialog with MCP setup instructions and closes on Escape or close click", async () => {
    const onClose = vi.fn();
    root = createRoot(host);
    await act(() => {
      root?.render(
        <ConnectAgentDialog businessName="Moss & Kettle" onClose={onClose} />,
      );
    });
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Connect Cuso to your own agent");
    expect(dialog?.textContent).toContain(CMO_MCP_ENDPOINT);
    expect(dialog?.textContent).toContain("Moss & Kettle");

    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(() => {
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Close"]')
        ?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
