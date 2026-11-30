import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsAdapter } from "nuqs/adapters/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";

import { CreateState } from "./create-state.client";
import { openNewSokoBotRoom } from "./open-new-soko-bot-room";

// A valid look, as the studio and the create action check it.
const { OWL } = vi.hoisted(() => ({
  OWL: "v1.owl.persimmon.peach.crimson.l.M.original.original.none.none",
}));
const pushMock = vi.fn();
const createMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: vi.fn() }),
}));

vi.mock("@/lib/actions/soko-bot/action", () => ({
  createSokoBotAction: (...args: unknown[]) => createMock(...args),
}));

vi.mock("./avatar-studio.client", () => ({
  AvatarStudio: ({
    code,
    onChange,
    compact,
    onMoreDetailsChange,
  }: {
    code: string | null;
    onChange: (code: string) => void;
    compact?: boolean;
    onMoreDetailsChange?: (open: boolean) => void;
  }) => (
    <div
      data-testid="avatar-studio"
      data-compact={String(!!compact)}
      data-code={code ?? ""}
    >
      <button type="button" onClick={() => onChange(OWL)}>
        owl look
      </button>
      <button type="button" onClick={() => onMoreDetailsChange?.(true)}>
        open details
      </button>
      <button type="button" onClick={() => onMoreDetailsChange?.(false)}>
        close details
      </button>
    </div>
  ),
}));

vi.mock("@/components/soko-bot/lazy-live-bot-avatar.client", () => ({
  LiveBotAvatarLazy: ({ code }: { code: string }) => (
    <span data-testid="mini-preview" data-code={code} />
  ),
}));

vi.mock("@/components/aurora-orb", () => ({
  AuroraOrb: () => <div data-testid="orb" />,
}));

vi.mock("./open-new-soko-bot-room", () => ({
  openNewSokoBotRoom: vi.fn(async () => "room-1"),
}));

/**
 * A browser's session history: push, replace, Back and Forward move the URL,
 * and Back and Forward fire `popstate`, as the phone's gestures do.
 */
function fakeHistory(search: string) {
  const replace = window.history.replaceState.bind(window.history);
  const entries = [new URL(search || "/", window.location.origin).href];
  let index = 0;
  replace(null, "", entries[0]);
  const go = (delta: number) => {
    // Like a browser, Back or Forward past either end does nothing.
    if (!entries[index + delta]) return;
    index += delta;
    replace(null, "", entries[index]);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  vi.spyOn(window.history, "pushState").mockImplementation((_, __, url) => {
    entries.splice(index + 1, entries.length, String(url));
    index += 1;
    replace(null, "", entries[index]);
  });
  vi.spyOn(window.history, "replaceState").mockImplementation((_, __, url) => {
    entries[index] = String(url);
    replace(null, "", entries[index]);
  });
  vi.spyOn(window.history, "back").mockImplementation(() => go(-1));
  vi.spyOn(window.history, "forward").mockImplementation(() => go(1));
  return { entries: () => entries.length };
}

function Adapter({ children }: { children: ReactNode }) {
  return <NuqsAdapter>{children}</NuqsAdapter>;
}

/** URL writes are batched; wait until the value lands. */
const urlHas = (key: string, value: string | null) =>
  waitFor(() =>
    expect(new URLSearchParams(window.location.search).get(key)).toBe(value),
  );

function renderCreate(search = "") {
  const history = fakeHistory(search);
  const view = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CreateState paidByOrganization={false} />
    </NextIntlClientProvider>,
    { wrapper: Adapter },
  );
  return { ...view, history };
}

describe("CreateState", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  afterEach(async () => {
    pushMock.mockClear();
    vi.useRealTimers();
    // Let batched URL writes land before the next test resets the URL.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    vi.restoreAllMocks();
  });

  it("hides the mobile tab bar while the flow is open", () => {
    const { unmount } = renderCreate();
    expect(document.body.dataset.sokoBotCreating).toBe("true");
    unmount();
    expect(document.body.dataset.sokoBotCreating).toBeUndefined();
  });

  it("asks for the name first, then the picture, with the steps shown", async () => {
    const user = userEvent.setup();
    renderCreate();

    expect(
      screen.getByRole("heading", { name: "Name your Soko Bot" }),
    ).toBeTruthy();
    expect(screen.getByRole("list", { name: "Step 1 of 3" })).toBeTruthy();
    // The studio already loads behind the first step.
    expect(await screen.findByTestId("avatar-studio")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Choose a look for Atlas" }),
    ).toBeNull();

    await user.type(screen.getByLabelText("Name"), "Atlas");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      screen.getByRole("heading", { name: "Choose a look for Atlas" }),
    ).toBeTruthy();
    expect(screen.getByRole("list", { name: "Step 2 of 3" })).toBeTruthy();
    // Setup shows the short studio; the full one is in the Change-look dialog.
    expect(screen.getByTestId("avatar-studio")).toHaveAttribute(
      "data-compact",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Atlas");
  });

  it("pushes the picture step into the URL with the name and look", async () => {
    const user = userEvent.setup();
    const { history } = renderCreate("?from=home");

    await user.type(screen.getByLabelText("Name"), " Atlas {Enter}");

    await urlHas("step", "picture");
    expect(window.history.pushState).toHaveBeenCalledTimes(1);
    expect(history.entries()).toBe(2);
    const url = new URLSearchParams(window.location.search);
    expect(url.get("name")).toBe("Atlas");
    expect(url.get("look")).toBeTruthy();
    expect(url.get("from")).toBe("home");
  });

  // The phone's back gesture: the name step, name kept, focus in the field.
  // Forward restores what was pushed, not the edit made meanwhile.
  it("keeps the pushed name and look across Back, edit and Forward", async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    await urlHas("step", "picture");
    await user.click(screen.getByRole("button", { name: "owl look" }));
    await urlHas("look", OWL);

    await act(async () => window.history.back());
    const input = screen.getByLabelText("Name");
    expect(input).toHaveValue("Atlas");
    await waitFor(() => expect(input).toHaveFocus());

    await user.clear(input);
    await user.type(input, "Juno");
    await act(async () => window.history.forward());
    const heading = screen.getByRole("heading", {
      name: "Choose a look for Atlas",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByTestId("avatar-studio")).toHaveAttribute(
      "data-code",
      OWL,
    );
    expect(screen.getByRole("button", { name: "Create Atlas" })).toBeTruthy();
  });

  it("swaps entries on Back and Continue, so they do not stack up", async () => {
    const user = userEvent.setup();
    const { history } = renderCreate();
    const back = () => user.click(screen.getByRole("button", { name: "Back" }));
    const next = () =>
      user.click(screen.getByRole("button", { name: "Continue" }));
    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    await urlHas("step", "picture");

    // The review's sequence: Continue, Back, browser Forward, Back, Continue.
    // Back swaps the picture entry for a name one, so Forward has nowhere to
    // go and stays on the name step; Continue takes that entry back.
    await back();
    await urlHas("step", "name");
    await act(async () => window.history.forward());
    expect(screen.getByLabelText("Name")).toHaveValue("Atlas");
    await next();
    await urlHas("step", "picture");
    await back();
    await urlHas("step", "name");
    await next();
    await urlHas("step", "picture");

    expect(history.entries()).toBe(2);
    expect(window.history.back).not.toHaveBeenCalled();
    // The first entry is still setup's own name step.
    await act(async () => window.history.back());
    expect(screen.getByLabelText("Name")).toHaveValue("Atlas");
    expect(window.location.search).toBe("");
  });

  // Back while the picture's push still waits in nuqs' write queue.
  it("stays in setup when Back comes before the picture's URL is written", async () => {
    const user = userEvent.setup();
    const { history } = renderCreate();
    // Synchronous events, so Back lands inside the 50 ms write window.
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Atlas" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(window.location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(window.location.search).toBe("");
    expect(window.history.back).not.toHaveBeenCalled();
    await urlHas("step", "name");
    expect(screen.getByLabelText("Name")).toHaveValue("Atlas");
    expect(history.entries()).toBeLessThanOrEqual(2);

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await urlHas("step", "picture");
    expect(
      screen.getByRole("heading", { name: "Choose a look for Atlas" }),
    ).toBeTruthy();
    expect(history.entries()).toBeLessThanOrEqual(2);
  });

  it("reopens the picture step from the URL after a reload", async () => {
    const user = userEvent.setup();
    const { history } = renderCreate(`?step=picture&name=Atlas&look=${OWL}`);

    expect(
      screen.getByRole("heading", { name: "Choose a look for Atlas" }),
    ).toBeTruthy();
    expect(await screen.findByTestId("avatar-studio")).toHaveAttribute(
      "data-code",
      OWL,
    );
    // Nothing of this flow to pop: Back stays on this page.
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(window.history.back).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Name")).toHaveValue("Atlas");
    await urlHas("step", "name");
    expect(history.entries()).toBe(1);
  });

  it.each([
    ["a look the studio cannot draw", "?step=picture&name=Atlas&look=v1-owl"],
    ["an empty look", "?step=picture&name=Atlas&look="],
    ["a blank name", `?step=picture&name=%20&look=${OWL}`],
    [
      "a name over 80 characters",
      `?step=picture&name=${"A".repeat(81)}&look=${OWL}`,
    ],
  ])("starts on the name step for %s in the URL", async (_, search) => {
    const user = userEvent.setup();
    renderCreate(search);

    expect(screen.queryByRole("heading", { name: /Choose a look/ })).toBeNull();
    const input = screen.getByLabelText("Name");
    await user.clear(input);
    await user.type(input, "Atlas{Enter}");
    expect(
      screen.getByRole("heading", { name: "Choose a look for Atlas" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create Atlas" })).toBeTruthy();
  });

  it("says on the picture step that the bot, not the picture, spends credits", async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      screen.getByText(
        "Atlas uses your credits while it works. You can set a daily limit in Atlas's settings.",
      ),
    ).toBeTruthy();
  });

  it("keeps Back beside Create in the pinned bar on the picture step", async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");

    const back = screen.getByRole("button", { name: "Back" });
    const create = screen.getByRole("button", { name: "Create Atlas" });
    // One pinned row: Back stays on screen while the pictures scroll.
    expect(back.parentElement).toBe(create.parentElement);
    expect(back.parentElement?.className).toContain("sticky");
  });

  // With More details open the big preview is scrolled away; each pick shows here instead.
  it("shows a live mini preview beside Back while More details is open", async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    expect(screen.queryByTestId("mini-preview")).toBeNull();

    await user.click(screen.getByRole("button", { name: "open details" }));
    await user.click(screen.getByRole("button", { name: "owl look" }));
    const mini = screen.getByTestId("mini-preview");
    expect(mini).toHaveAttribute("data-code", OWL);
    // In the pinned bar, beside Back and Create.
    expect(mini.closest(".sticky")).toBe(
      screen.getByRole("button", { name: "Back" }).parentElement,
    );

    await user.click(screen.getByRole("button", { name: "close details" }));
    expect(screen.queryByTestId("mini-preview")).toBeNull();
  });

  // The mini avatar takes room from Create; Back gives it back as an icon, so a
  // long name fits as well as with More details closed.
  it("shrinks Back to its icon while More details is open, keeping its name", async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    const back = screen.getByRole("button", { name: "Back" });
    expect(within(back).getByText("Back")).not.toHaveClass("sr-only");

    await user.click(screen.getByRole("button", { name: "open details" }));
    expect(back).toHaveAccessibleName("Back");
    expect(back).toHaveClass("size-10");
    expect(within(back).getByText("Back")).toHaveClass("sr-only");

    await user.click(screen.getByRole("button", { name: "close details" }));
    expect(within(back).getByText("Back")).not.toHaveClass("sr-only");
  });

  it("says a name is needed in the page, not a browser bubble, when it is empty", async () => {
    const user = userEvent.setup();
    renderCreate();
    const input = screen.getByLabelText("Name");

    // Without `noValidate` the browser blocks the submit with its own bubble first.
    expect(input).toBeRequired();
    expect(input.closest("form")).toHaveAttribute("novalidate");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Enter a name.");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a name.");
    expect(input).toHaveFocus();
  });

  it("says a name is needed when it holds only spaces", async () => {
    const user = userEvent.setup();
    renderCreate();
    const input = screen.getByLabelText("Name");

    await user.type(input, "   ");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      screen.getByRole("heading", { name: "Name your Soko Bot" }),
    ).toBeTruthy();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Enter a name.");
    expect(input).toHaveFocus();

    await user.type(input, "Atlas");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("moves focus into each step, since the old step hides the focused control", async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Choose a look for Atlas" }),
      ).toHaveFocus(),
    );

    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
  });

  it.each([
    ["spaced", "Pebble the Very Helpful Office Companion"],
    // The field allows 80 characters; one unbroken word must wrap too.
    ["unbroken", "W".repeat(80)],
  ])(
    "keeps a long %s name inside the phone width on the picture step",
    async (_, name) => {
      const user = userEvent.setup();
      renderCreate();

      await user.type(screen.getByLabelText("Name"), `${name}{Enter}`);

      // Buttons never wrap, so the label truncates; the full name stays its name.
      const label = screen.getByText(`Create ${name}`);
      expect(label).toHaveClass("truncate");
      expect(label.closest("button")).toHaveAccessibleName(`Create ${name}`);
      expect(
        screen.getByRole("heading", { name: `Choose a look for ${name}` }),
      ).toHaveClass("wrap-anywhere");
    },
  );

  it("locks the studio while the bot is being created", async () => {
    const user = userEvent.setup();
    const created = Promise.withResolvers();
    createMock.mockReturnValue(created.promise);
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    const pictures = (await screen.findByTestId("avatar-studio")).closest(
      "fieldset",
    );
    expect(pictures).not.toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Create Atlas" }));
    expect(pictures).toBeDisabled();
    // A create left pending holds every later transition in this worker.
    await act(async () =>
      created.resolve({ ok: false, error: { message: "stopped" } }),
    );
  });

  it("locks Create while it creates", async () => {
    const user = userEvent.setup();
    createMock.mockClear();
    const created = Promise.withResolvers();
    createMock.mockReturnValue(created.promise);
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    const createButton = screen.getByRole("button", { name: "Create Atlas" });
    await user.click(createButton);
    await user.click(createButton);

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createButton).toHaveAttribute("aria-busy", "true");
    // A create left pending holds every later transition in this worker.
    await act(async () =>
      created.resolve({ ok: false, error: { message: "stopped" } }),
    );
  });

  it("picks an initial avatar code when entering the picture step", async () => {
    const user = userEvent.setup();
    renderCreate();

    expect(await screen.findByTestId("avatar-studio")).toHaveAttribute(
      "data-code",
      "",
    );
    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    const studio = await screen.findByTestId("avatar-studio");
    expect(studio.getAttribute("data-code")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create Atlas" })).toBeEnabled();
  });

  it("creates the bot with the look picked in the studio", async () => {
    // The reveal holds the transition for 1.5s; run it out before the end.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout"] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    createMock.mockResolvedValue({
      ok: true,
      value: {
        id: "bot-1",
        name: "Atlas",
        userId: "u1",
        avatarSeed: null,
        avatarCode: OWL,
        avatarImageUrl: "https://blob.test/o.png",
      },
    });
    renderCreate();

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    await user.click(await screen.findByRole("button", { name: "owl look" }));
    await user.click(screen.getByRole("button", { name: "Create Atlas" }));

    expect(createMock).toHaveBeenCalledWith({
      input: {
        name: "Atlas",
        avatarCode: OWL,
        // Its stand-up and wraps run on the browser's clock, not Core's default.
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    expect(await screen.findByText("Meet Atlas")).toBeTruthy();
    // Opened from Soko Bots, not setup: the bot still says hello in its room.
    expect(openNewSokoBotRoom).toHaveBeenCalledWith("bot-1");
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(pushMock).toHaveBeenCalled();
  });

  it("keeps Create disabled over the Avatar Studio loading placeholder until the preview mounts", async () => {
    const user = userEvent.setup();
    vi.resetModules();
    const loadGate = Promise.withResolvers<void>();
    vi.doMock("next/dynamic", async () => {
      const React = await import("react");
      return {
        default: (
          loader: () => Promise<{ default: React.ComponentType<unknown> }>,
          options?: { loading?: () => React.ReactNode },
        ) => {
          return function DeferredDynamic(props: Record<string, unknown>) {
            const [Loaded, setLoaded] = React.useState<{
              Comp: React.ComponentType<Record<string, unknown>>;
            } | null>(null);
            React.useEffect(() => {
              let cancelled = false;
              void loadGate.promise
                .then(() => loader())
                .then((mod) => {
                  if (!cancelled) {
                    setLoaded({
                      Comp: mod.default as React.ComponentType<
                        Record<string, unknown>
                      >,
                    });
                  }
                });
              return () => {
                cancelled = true;
              };
            }, []);
            if (!Loaded) {
              return options?.loading ? options.loading() : null;
            }
            const Comp = Loaded.Comp;
            return React.createElement(Comp, props);
          };
        },
      };
    });
    const { CreateState: DeferredCreateState } = await import(
      "./create-state.client"
    );
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <DeferredCreateState paidByOrganization={false} />
      </NextIntlClientProvider>,
      { wrapper: Adapter },
    );

    await user.type(screen.getByLabelText("Name"), "Atlas{Enter}");
    expect(screen.queryByTestId("avatar-studio")).toBeNull();
    expect(screen.getByRole("button", { name: "Create Atlas" })).toBeDisabled();

    await act(async () => {
      loadGate.resolve();
      await Promise.resolve();
    });
    expect(await screen.findByTestId("avatar-studio")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create Atlas" })).toBeEnabled();
    vi.doUnmock("next/dynamic");
  });
});
