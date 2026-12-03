import type { Contact } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type MentionCaret, useDocumentMention } from "./use-document-mention";

/** Each search answers only when the test says so. */
const pending = vi.hoisted(
  () => new Map<string, (contacts: Partial<Contact>[]) => void>(),
);
vi.mock("@/lib/services/contacts.client", () => ({
  contactsService: {
    list: (query: { search?: string }) =>
      new Promise((resolve) =>
        pending.set(query.search ?? "", (contacts) =>
          resolve({ contacts, nextCursor: null, total: contacts.length }),
        ),
      ),
  },
}));

const ADA = { id: "c-ada", name: "Ada" } as Contact;
const BOB = { id: "c-bob", name: "Bob" } as Contact;
const GRACE = { id: "c-grace", name: "Grace" } as Contact;

function caret(before: string): MentionCaret {
  return {
    before,
    lineFrom: 10,
    blocked: false,
    coords: { left: 40, bottom: 100 },
    viewport: { width: 1440, height: 900 },
  };
}

function setup() {
  const onPick = vi.fn();
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => useDocumentMention({ organizationId: null, onPick }),
    { wrapper },
  );
  return { hook, onPick };
}

async function answer(search: string, contacts: Contact[]) {
  await waitFor(() => expect(pending.has(search)).toBe(true));
  await act(async () => pending.get(search)!(contacts));
}

beforeEach(() => pending.clear());

describe("useDocumentMention", () => {
  it("moves with the arrows and picks the active contact on Enter", async () => {
    const { hook, onPick } = setup();
    act(() => hook.result.current.sync(caret("Met @A")));
    await answer("A", [ADA, BOB]);
    await waitFor(() => expect(hook.result.current.contacts).toHaveLength(2));

    act(() => void hook.result.current.key("down"));
    expect(hook.result.current.active).toBe(1);
    act(() => void hook.result.current.key("enter"));
    // The @ sits at offset 4 of the line, which starts at 10.
    expect(onPick).toHaveBeenCalledWith(BOB, 14);
    expect(hook.result.current.position).toBeNull();
  });

  it("never picks a contact from an earlier query", async () => {
    const { hook, onPick } = setup();
    act(() => hook.result.current.sync(caret("Met @A")));
    await answer("A", [ADA]);
    await waitFor(() => expect(hook.result.current.contacts).toEqual([ADA]));

    // A new query before its answer arrives: nothing to pick, Enter falls through.
    act(() => hook.result.current.sync(caret("Met @Gr")));
    expect(hook.result.current.contacts).toEqual([]);
    let used = true;
    act(() => {
      used = hook.result.current.key("enter");
    });
    expect(used).toBe(false);
    expect(onPick).not.toHaveBeenCalled();

    await answer("Gr", [GRACE]);
    await waitFor(() => expect(hook.result.current.contacts).toEqual([GRACE]));
  });

  it("stays closed after Escape until the @ is gone", async () => {
    const { hook } = setup();
    act(() => hook.result.current.sync(caret("Met @A")));
    expect(hook.result.current.position).not.toBeNull();
    act(() => void hook.result.current.key("escape"));
    expect(hook.result.current.position).toBeNull();

    act(() => hook.result.current.sync(caret("Met @Ad")));
    expect(hook.result.current.position).toBeNull();
    act(() => hook.result.current.sync(caret("Met ")));
    act(() => hook.result.current.sync(caret("Met @")));
    expect(hook.result.current.position).not.toBeNull();
  });
});
