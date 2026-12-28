import { act, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

import { CORE_AUTH_UNAVAILABLE_ERROR_DIGEST } from "@/lib/auth/errors";
import MailboxesError from "./error";

const copy = en.App.Mailboxes.Error;
const page = (error: Error, retry: () => void) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <MailboxesError error={error} retry={retry} />
  </NextIntlClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers();
  captureException.mockClear();
});
afterEach(() => void vi.useRealTimers());

it("shows Core's own outage at once, without trying again", () => {
  const retry = vi.fn();
  render(
    page(
      Object.assign(new Error("masked"), {
        digest: CORE_AUTH_UNAVAILABLE_ERROR_DIGEST,
      }),
      retry,
    ),
  );
  expect(
    screen.getByRole("heading", { name: en.App.Error.unavailableTitle }),
  ).toBeInTheDocument();
  act(() => void vi.advanceTimersByTime(60_000));
  expect(retry).not.toHaveBeenCalled();
});

it("tries again by itself, and reports only a failure that stays", () => {
  const retry = vi.fn();
  const { rerender } = render(page(new Error("busy"), retry));
  for (let tries = 1; tries <= 4; tries += 1) {
    expect(screen.getByRole("status")).toHaveTextContent(copy.retrying);
    act(() => void vi.advanceTimersByTime(8_000));
    expect(retry).toHaveBeenCalledTimes(tries);
    expect(captureException).not.toHaveBeenCalled();
    rerender(page(new Error("busy"), retry));
  }
  expect(screen.getByRole("heading", { name: copy.title })).toBeInTheDocument();
  expect(captureException).toHaveBeenCalledOnce();
});
