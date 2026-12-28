import {
  AVATAR_ANIMALS,
  AVATAR_BACKGROUNDS,
  type AvatarLook,
  featureOptions,
  formatAvatarCode,
  isReadable,
  originalAvatarLook,
  parseAvatarCode,
} from "@sokosumi/soko-bot";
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
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SETUP_ASSISTANT_MESSAGE_PATHS } from "@/i18n/message-namespaces";
import { pickMessages } from "@/i18n/pick-messages";
import en from "@/messages/en.json";

import { AvatarStudio, AvatarStudioDialog } from "./avatar-studio.client";

const saveMock = vi.fn();
const refreshed = vi.fn();

vi.mock("@/lib/actions/soko-bot/action", () => ({
  setSokoBotAvatarCodeAction: (...args: unknown[]) => saveMock(...args),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The live preview needs WebGL; the studio's job is the look it builds.
vi.mock("@/components/soko-bot/live-bot-avatar.client", () => ({
  default: ({ code }: { code: string }) => (
    <div data-testid="preview" data-code={code} />
  ),
}));

const colours = en.App.SokoBot.AvatarStudio.colours;
const fox = originalAvatarLook("fox");

function withIntl(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {node}
    </NextIntlClientProvider>
  );
}

/** Tab stops in a radio group: Radix's roving root takes Tab and hands it to the checked item. */
function tabStops(group: HTMLElement): HTMLElement[] {
  return [group, ...within(group).getAllByRole("radio")].filter(
    (element) => element.tabIndex >= 0,
  );
}

function lastCode(onChange: ReturnType<typeof vi.fn>): string {
  return onChange.mock.calls.at(-1)?.[0] as string;
}

function ControlledStudio({
  initialCode,
  onChange,
  compact,
}: {
  initialCode: string;
  onChange?: (code: string) => void;
  compact?: boolean;
}) {
  const [code, setCode] = useState(initialCode);
  return (
    <AvatarStudio
      code={code}
      compact={compact}
      onChange={(next) => {
        setCode(next);
        onChange?.(next);
      }}
    />
  );
}

/**
 * Presses and releases ArrowRight at once, then lets Radix move focus a tick
 * later. A release before that tick (scripted input, some assistive tech)
 * must still choose the radio that takes focus.
 */
async function pressArrowRight(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{ArrowRight}");
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("AvatarStudio", () => {
  it("names every control with setup's messages, not raw keys", () => {
    // `/setup/assistant` hands the client only its own bag; a key outside it
    // shows as `App.SokoBot.AvatarStudio.states.idle` and widens the phone page.
    render(
      <NextIntlClientProvider
        locale="en"
        messages={pickMessages(en, SETUP_ASSISTANT_MESSAGE_PATHS)}
        onError={() => {}}
      >
        <AvatarStudio code={formatAvatarCode(fox)} onChange={vi.fn()} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("radio", { name: "Idle" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("App.SokoBot");
  });

  it("opens on the code it is given without firing onChange until edited", () => {
    const onChange = vi.fn();
    render(
      withIntl(
        <AvatarStudio code={formatAvatarCode(fox)} onChange={onChange} />,
      ),
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("preview")).toHaveAttribute(
      "data-code",
      formatAvatarCode(fox),
    );
  });

  it("hides the colours that would be hard to see with the other picks", () => {
    render(
      withIntl(
        <AvatarStudio code={formatAvatarCode(fox)} onChange={vi.fn()} />,
      ),
    );
    const row = within(screen.getByRole("radiogroup", { name: "Background" }));
    let hidden = 0;
    for (const bg of AVATAR_BACKGROUNDS) {
      const shown = row.queryByRole("radio", { name: colours[bg] }) !== null;
      // The current pick always shows, so the row never loses its choice.
      expect(shown).toBe(bg === fox.bg || isReadable(bg, fox.body, fox.mark));
      if (!shown) hidden++;
    }
    expect(hidden).toBeGreaterThan(0);
    // Every shown swatch can be picked; none is greyed out.
    for (const radio of screen.getAllByRole("radio")) {
      if (radio.getAttribute("style")?.includes("background-color")) {
        expect((radio as HTMLButtonElement).disabled).toBe(false);
      }
    }
  });

  it("disables the mouths and cheeks an animal's drawing cannot take", async () => {
    const user = userEvent.setup();
    const plain = AVATAR_ANIMALS.find(
      (a) => featureOptions(a).mouth.length === 1,
    );
    expect(plain).toBeTruthy();
    render(withIntl(<ControlledStudio initialCode={formatAvatarCode(fox)} />));
    await user.click(
      screen.getByRole("radio", {
        name: en.App.SokoBot.AvatarStudio.animals[
          plain as keyof typeof en.App.SokoBot.AvatarStudio.animals
        ],
      }),
    );
    const mouth = within(screen.getByRole("group", { name: "Mouth" }));
    expect(mouth.getByRole("radio", { name: "Smile" })).toBeDisabled();
    expect(mouth.getByRole("radio", { name: "Original" })).toBeEnabled();
  });

  it("takes one Tab stop for the animals and moves the choice with the arrow keys", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const group = screen.getByRole("radiogroup", { name: "Animal" });
    const animals = within(group);
    const radios = animals.getAllByRole("radio");
    expect(radios).toHaveLength(AVATAR_ANIMALS.length);
    const at = AVATAR_ANIMALS.indexOf("fox");
    expect(radios[at]).toBeChecked();
    expect(tabStops(group)).toHaveLength(1);

    act(() => radios[at].focus());
    await pressArrowRight(user);
    const next = AVATAR_ANIMALS[(at + 1) % AVATAR_ANIMALS.length];
    const moved = animals.getByRole("radio", {
      name: en.App.SokoBot.AvatarStudio.animals[
        next as keyof typeof en.App.SokoBot.AvatarStudio.animals
      ],
    });
    expect(moved).toHaveFocus();
    expect(moved).toBeChecked();
    expect(parseAvatarCode(lastCode(onChange))?.animal).toBe(next);
  });

  it("moves a colour row's choice with the arrow keys past the unreadable ones", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const group = screen.getByRole("radiogroup", { name: "Background" });
    const row = within(group);
    const current = row.getByRole("radio", { checked: true });
    expect(tabStops(group)).toHaveLength(1);
    act(() => current.focus());
    await pressArrowRight(user);
    const bg = parseAvatarCode(lastCode(onChange))?.bg;
    expect(bg).toBeDefined();
    expect(bg).not.toBe(fox.bg);
    expect(isReadable(bg as typeof fox.bg, fox.body, fox.mark)).toBe(true);
    expect(
      row.getByRole("radio", { name: colours[bg as keyof typeof colours] }),
    ).toHaveFocus();
  });

  it("keeps the look when a press on an animal or a colour is cancelled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const animals = within(screen.getByRole("radiogroup", { name: "Animal" }));
    const owl = animals.getByRole("radio", { name: "Owl" });
    const background = within(
      screen.getByRole("radiogroup", { name: "Background" }),
    );
    const swatch = background
      .getAllByRole("radio")
      .find(
        (radio) =>
          !(radio as HTMLButtonElement).disabled &&
          radio.getAttribute("aria-checked") === "false",
      );
    if (!swatch) throw new Error("no other readable background");
    const away = screen.getByRole("button", { name: "Shuffle" });
    // Press, slide off and release elsewhere: no click (WCAG 2.5.2).
    for (const target of [owl, swatch]) {
      await user.pointer([
        { keys: "[MouseLeft>]", target },
        { target: away },
        { keys: "[/MouseLeft]" },
      ]);
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(owl).not.toBeChecked();
    expect(swatch).not.toBeChecked();

    await user.click(owl);
    expect(parseAvatarCode(lastCode(onChange))?.animal).toBe("owl");
  });

  it("keeps the look when focus alone lands on an animal or a colour", () => {
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const owl = screen.getByRole("radio", { name: "Owl" });
    const swatch = within(
      screen.getByRole("radiogroup", { name: "Background" }),
    )
      .getAllByRole("radio")
      .find(
        (radio) =>
          !(radio as HTMLButtonElement).disabled &&
          radio.getAttribute("aria-checked") === "false",
      );
    if (!swatch) throw new Error("no other readable background");
    act(() => owl.focus());
    act(() => swatch.focus());
    expect(swatch).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves no choice behind after a modified arrow on the animals or colours", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const animals = within(screen.getByRole("radiogroup", { name: "Animal" }));
    const background = within(
      screen.getByRole("radiogroup", { name: "Background" }),
    );
    for (const row of [animals, background]) {
      const current = row.getByRole("radio", { checked: true });
      const other = row
        .getAllByRole("radio")
        .find(
          (radio) =>
            radio !== current && !(radio as HTMLButtonElement).disabled,
        );
      if (!other) throw new Error("no other choice");
      act(() => current.focus());
      // Radix moves focus only for a plain arrow; a chord does nothing.
      await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(current).toHaveFocus();
      act(() => other.focus());
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the look when a cancelled press comes while an arrow is held elsewhere", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const shuffle = screen.getByRole("button", { name: "Shuffle" });
    const owl = screen.getByRole("radio", { name: "Owl" });
    const swatch = within(
      screen.getByRole("radiogroup", { name: "Background" }),
    )
      .getAllByRole("radio")
      .find(
        (radio) =>
          !(radio as HTMLButtonElement).disabled &&
          radio.getAttribute("aria-checked") === "false",
      );
    if (!swatch) throw new Error("no other readable background");
    for (const target of [owl, swatch]) {
      act(() => shuffle.focus());
      await user.keyboard("{ArrowRight>}");
      await user.pointer([
        { keys: "[MouseLeft>]", target },
        { target: shuffle },
        { keys: "[/MouseLeft]" },
      ]);
      await user.keyboard("{/ArrowRight}");
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shuffles to another valid look", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <ControlledStudio
          initialCode={formatAvatarCode(fox)}
          onChange={onChange}
        />,
      ),
    );
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      await user.click(screen.getByRole("button", { name: "Shuffle" }));
      const code = lastCode(onChange);
      expect(parseAvatarCode(code)).not.toBeNull();
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("in setup shows the preview, Shuffle and animals first, the rest under More details", async () => {
    const user = userEvent.setup();
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
        />,
      ),
    );
    expect(screen.getByTestId("preview")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shuffle" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Owl" })).toBeTruthy();
    // Preview states belong to the Change-look dialog, not setup.
    expect(
      screen.queryByRole("radiogroup", { name: "Preview state" }),
    ).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Background" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /More details/ }));
    expect(
      screen.getByRole("radiogroup", { name: "Background" }),
    ).toBeVisible();
    expect(screen.getByRole("group", { name: "Headwear" })).toBeTruthy();
    expect(
      screen.queryByRole("radiogroup", { name: "Preview state" }),
    ).toBeNull();
  });

  // More details sits at the foot of setup, beside the pinned Create, so the
  // fold would open below the screen with nothing to show it did.
  it("in setup brings More details to the top once its fold has opened", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
        />,
      ),
    );
    const trigger = screen.getByRole("button", { name: /More details/ });

    await user.click(trigger);
    // The fold is still growing; there is nothing below to scroll to yet.
    expect(scrollIntoView).not.toHaveBeenCalled();
    const fold = screen
      .getByRole("radiogroup", { name: "Background" })
      .closest("[data-state]") as Element;
    fireEvent.animationStart(fold);
    fireEvent.animationEnd(fold);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(trigger);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    vi.restoreAllMocks();
  });

  // Setup hides this step behind Name; showing it again replays the open fold's
  // animation, which must not drag the reader past the heading.
  it("in setup stays put when the open fold's animation replays", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
        />,
      ),
    );
    await user.click(screen.getByRole("button", { name: /More details/ }));
    const fold = screen
      .getByRole("radiogroup", { name: "Background" })
      .closest("[data-state]") as Element;
    fireEvent.animationStart(fold);
    fireEvent.animationEnd(fold);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.animationStart(fold);
    fireEvent.animationEnd(fold);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  // Back pressed while the fold still grows cancels its animation, so only the
  // replay ends.
  it("in setup stays put when the fold was hidden before it had opened", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
        />,
      ),
    );
    await user.click(screen.getByRole("button", { name: /More details/ }));
    const fold = screen
      .getByRole("radiogroup", { name: "Background" })
      .closest("[data-state]") as Element;
    fireEvent.animationStart(fold);

    fireEvent.animationStart(fold);
    fireEvent.animationEnd(fold);

    expect(scrollIntoView).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  // Setup shows a small live preview in its pinned bar while the big one is scrolled away.
  it("in setup tells the caller when More details opens and closes", async () => {
    const user = userEvent.setup();
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const onMoreDetailsChange = vi.fn();
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
          onMoreDetailsChange={onMoreDetailsChange}
        />,
      ),
    );
    const trigger = screen.getByRole("button", { name: /More details/ });

    await user.click(trigger);
    expect(onMoreDetailsChange).toHaveBeenLastCalledWith(true);
    await user.click(trigger);
    expect(onMoreDetailsChange).toHaveBeenLastCalledWith(false);
    vi.restoreAllMocks();
  });

  it("in setup jumps to More details when motion is reduced", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
        }) as MediaQueryList,
    );
    render(
      withIntl(
        <AvatarStudio
          compact
          code={formatAvatarCode(fox)}
          onChange={vi.fn()}
        />,
      ),
    );
    const trigger = screen.getByRole("button", { name: /More details/ });

    // No animation runs, so the fold has its height on the next frame.
    await user.click(trigger);
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "start",
        behavior: "auto",
      }),
    );
    expect(scrollIntoView.mock.contexts[0]).toBe(trigger);
    vi.restoreAllMocks();
  });

  it("changes the preview state without touching the look", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      withIntl(
        <AvatarStudio code={formatAvatarCode(fox)} onChange={onChange} />,
      ),
    );
    const calls = onChange.mock.calls.length;
    await user.click(screen.getByRole("radio", { name: "Sleeping" }));
    expect(onChange.mock.calls.length).toBe(calls);
  });
});

describe("AvatarStudioDialog", () => {
  function open(initial: AvatarLook = fox) {
    const user = userEvent.setup();
    render(
      withIntl(
        <AvatarStudioDialog
          open
          onOpenChange={vi.fn()}
          initialCode={formatAvatarCode(initial)}
          botId="bot-9"
          onSaved={refreshed}
        />,
      ),
    );
    return user;
  }

  it("holds Save until the look changes, then sends the formatted code for that bot", async () => {
    saveMock.mockResolvedValue({
      ok: true,
      value: { avatarCode: "x", avatarImageUrl: "y" },
    });
    const user = open();
    const save = screen.getByRole("button", { name: "Save look" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(save).toBeEnabled();
    const sent = screen
      .getByTestId("preview")
      .getAttribute("data-code") as string;
    await user.click(save);
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith({ code: sent, botId: "bot-9" }),
    );
    expect(parseAvatarCode(sent)).not.toBeNull();
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
  });

  it("closes at once on save, without waiting on the console's own refresh", async () => {
    saveMock.mockResolvedValue({
      ok: true,
      value: { avatarCode: "x", avatarImageUrl: "y" },
    });
    // The console's own refresh can be slow on a cold preview; closing must not wait on it.
    let finish = () => {};
    const slowRefresh = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      withIntl(
        <AvatarStudioDialog
          open
          onOpenChange={onOpenChange}
          initialCode={formatAvatarCode(fox)}
          onSaved={slowRefresh}
        />,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Shuffle" }));
    await user.click(screen.getByRole("button", { name: "Save look" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(slowRefresh).toHaveBeenCalled();
    await act(async () => finish());
  });

  it("says the look is taken, inline, and clears it on the next change", async () => {
    saveMock.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", kind: "avatar_code_taken" },
    });
    const user = open();
    await user.click(screen.getByRole("button", { name: "Shuffle" }));
    await user.click(screen.getByRole("button", { name: "Save look" }));
    expect(
      await screen.findByText(
        "That look is taken. Change one thing or shuffle.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(screen.queryByText(/That look is taken/)).toBeNull();
  });
});
