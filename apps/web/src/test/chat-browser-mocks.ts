import { vi } from "vitest";

// Keep Next navigation and server-only modules out of the browser graph.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/chat",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/org-presence-provider", () => ({
  useMemberPresence: (_id: string, fallback: unknown) => fallback,
}));
vi.mock("@/lib/actions/soko-bot/action", () => ({}));
vi.mock("@/lib/actions/project/action", () => ({}));
vi.mock("@/app/chat/signal-actions", () => ({}));
vi.mock("@/lib/actions/task/action", () => ({}));
vi.mock("@/lib/actions/task/load-workspace-tags", () => ({}));
vi.mock("@/components/chat/select-project-action", () => ({}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));
