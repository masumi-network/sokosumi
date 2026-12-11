import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { seoTestWorkspace } from "./seo-test-fixture";
import { useSeoChat } from "./use-seo-chat";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: null }, user: { id: "owner" } },
  }),
}));
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

describe("SEO chat billing retry", () => {
  it.each([422, "network"] as const)(
    "uses the correct attempt key after %s",
    async (failure) => {
      const keys: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, options?: RequestInit) => {
          if (options?.method === "POST") {
            keys.push(JSON.parse(String(options.body)).idempotencyKey);
            if (failure === "network")
              throw new Error("Connection lost after send");
            return new Response("{}", { status: 422 });
          }
          return Response.json({ sharing: "personal", turns: [] });
        }),
      );
      const client = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
          mutations: { gcTime: Number.POSITIVE_INFINITY },
        },
      });
      clients.push(client);
      const model = {
        data: { ...seoTestWorkspace(), auditId: "audit" },
        chatOpen: true,
        filters: {},
      } as SeoWorkspaceModel;
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <NextIntlClientProvider
            locale="en"
            timeZone="UTC"
            messages={messages}
          >
            {children}
          </NextIntlClientProvider>
        </QueryClientProvider>
      );
      const { result } = renderHook(() => useSeoChat(model), { wrapper });
      await waitFor(() => expect(result.current.history.isSuccess).toBe(true));
      act(() => result.current.setQuestion("What should I fix?"));
      await act(async () => {
        await result.current.send();
      });
      expect(result.current.question).toBe("What should I fix?");
      if (failure === 422)
        expect(result.current.error).toContain("Not enough credits");
      await act(async () => {
        await result.current.send();
      });
      expect(keys).toHaveLength(2);
      if (failure === 422) expect(keys[1]).not.toBe(keys[0]);
      else expect(keys[1]).toBe(keys[0]);
    },
  );

  it("drops a stale queued plan reference when auditPlanChatAvailable becomes false before send", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options?: RequestInit) => {
        if (options?.method === "POST") {
          bodies.push(JSON.parse(String(options.body)));
          return Response.json({
            id: "reply-1",
            question: "Why?",
            response: "Answer.",
            status: "completed",
            actions: [],
            scope: { pageIds: [] },
            createdAt: new Date().toISOString(),
          });
        }
        return Response.json({ sharing: "organization", turns: [] });
      }),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      },
    });
    clients.push(client);
    const base = seoTestWorkspace();
    const obsId = "obs-task-plan";
    const model = {
      data: {
        ...base,
        auditId: "audit",
        observations: [
          {
            id: obsId,
            kind: "audit_full",
            auditPlanAudience: "task",
            auditPlanChatAvailable: false,
          },
        ],
      },
      chatOpen: true,
      chatDraft: {
        id: 1,
        text: "Discuss this plan",
        plan: { observationId: obsId, audience: "task" as const },
        identity: "id",
      },
      setChatDraft: vi.fn(),
      filters: {},
    } as unknown as SeoWorkspaceModel;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
          {children}
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useSeoChat(model, {
          enabled: true,
          defaultPlan: { observationId: obsId, audience: "task" },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.history.isSuccess).toBe(true));
    act(() => result.current.setQuestion("Why?"));
    await act(async () => {
      await result.current.send();
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("plan");
  });

  it("clears shared sending state when a chat surface unmounts mid-send", async () => {
    const setChatSending = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, options?: RequestInit) => {
        if (options?.method === "POST") {
          return new Promise<Response>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          });
        }
        return Promise.resolve(
          Response.json({ sharing: "personal", turns: [] }),
        );
      }),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      },
    });
    clients.push(client);
    const model = {
      data: { ...seoTestWorkspace(), auditId: "audit" },
      chatOpen: true,
      setChatSending,
      filters: {},
    } as unknown as SeoWorkspaceModel;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
          {children}
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
    const { result, unmount } = renderHook(
      () => useSeoChat(model, { enabled: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.history.isSuccess).toBe(true));
    act(() => result.current.setQuestion("Still running?"));
    act(() => {
      void result.current.send();
    });
    expect(setChatSending).toHaveBeenCalledWith(true);
    unmount();
    expect(setChatSending).toHaveBeenLastCalledWith(false);
  });
});
