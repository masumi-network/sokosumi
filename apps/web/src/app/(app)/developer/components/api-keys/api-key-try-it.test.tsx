import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import messages from "@/messages/en.json";

import { ApiKeyTryIt } from "./api-key-try-it";
import type { TestApiKey } from "./types";
import { apiKeyCurlCommand } from "./utils";

const KEY = "soko_mainnet_secret123";

function renderTryIt(testApiKey: TestApiKey) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <ApiKeyTryIt apiKey={KEY} testApiKey={testApiKey} />
    </NextIntlClientProvider>,
  );
}

describe("apiKeyCurlCommand", () => {
  it("calls /users/me with the key from the environment", () => {
    expect(apiKeyCurlCommand("https://api.sokosumi.com/v1/")).toBe(
      'curl -H "Authorization: Bearer $SOKOSUMI_API_KEY" https://api.sokosumi.com/v1/users/me',
    );
  });
});

describe("ApiKeyTryIt", () => {
  it("never prints the key itself in a command", () => {
    renderTryIt(vi.fn());

    expect(screen.getByRole("heading", { name: "Try it" })).toBeInTheDocument();
    expect(screen.getByText(/read -rs SOKOSUMI_API_KEY/)).toBeInTheDocument();
    expect(screen.getByText("sokosumi auth whoami")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy curl command" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(KEY))).toBeNull();
    // Commands wrap so the whole line stays readable.
    expect(screen.getByText(/^curl -H/)).toHaveClass("whitespace-pre-wrap");
  });

  it("shows who the key acts as", async () => {
    const testApiKey = vi.fn<TestApiKey>().mockResolvedValue({
      ok: true,
      value: { name: "Ada Lovelace", email: "ada@example.com" },
    });
    renderTryIt(testApiKey);

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));

    expect(
      await screen.findByText("Works. This key acts as Ada Lovelace."),
    ).toHaveAttribute("role", "status");
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(testApiKey).toHaveBeenCalledWith({ apiKey: KEY });
  });

  it("says Core refused the key, with its status", async () => {
    renderTryIt(
      vi.fn<TestApiKey>().mockResolvedValue({
        ok: false,
        error: { code: "UNAUTHORIZED", status: 401 },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));

    expect(
      await screen.findByText(/^Sokosumi refused this key \(HTTP 401\)\./),
    ).toHaveAttribute("role", "status");
  });

  it("does not blame the key for a Core error", async () => {
    renderTryIt(
      vi.fn<TestApiKey>().mockResolvedValue({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", status: 500 },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));

    expect(
      await screen.findByText(
        "Sokosumi could not check the key right now (HTTP 500). Try again in a moment.",
      ),
    ).toHaveAttribute("role", "status");
    expect(screen.queryByText(/Create a new key/)).toBeNull();
  });

  it("keeps the key view when the test request itself fails", async () => {
    renderTryIt(
      vi.fn<TestApiKey>().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));

    expect(
      await screen.findByText(
        "Unable to test the key. Check your connection and try again.",
      ),
    ).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Test key" })).toBeEnabled();
  });

  it("asks to retry when Core cannot be reached", async () => {
    renderTryIt(
      vi.fn<TestApiKey>().mockResolvedValue({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Test key" }));

    expect(
      await screen.findByText(
        "Unable to test the key. Check your connection and try again.",
      ),
    ).toHaveAttribute("role", "status");
  });
});
