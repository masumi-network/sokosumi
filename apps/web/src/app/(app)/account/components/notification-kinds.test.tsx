import { expectConsole } from "@sokosumi/utils/test-console";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMyPreferencesQueryKey } from "@/queries/preferences";
import { CELL_TRACK, CELL_TRACK_SPAN } from "./notification-cells";
import { NotificationKinds } from "./notification-kinds";

const patchMyPreferences = vi.fn();
const getMyPreferences = vi.fn();
const setAccountEnabled = vi.fn();
const setDeviceEnabled = vi.fn();
const setMarketing = vi.fn();
let isAccountEnabled = true;
let isDeviceEnabled = true;
/** Whether the browser has answered whether it holds a subscription. */
let isDeviceKnown = true;
/** Null until the capability read lands, which is not an answer. */
let isSupported: boolean | null = true;
/** Only ever read while `isSupported` is false: an iPhone outside the app. */
let isInstallable = false;
let isBlocked = false;
/** A push write of any kind is already running. */
let isSaving = false;
let canToggleAccount = true;
let marketing = false;
/** A marketing write is already in flight when the row is drawn. */
let marketingSaving = false;
let session: { user: { id: string } } | null = { user: { id: "user_1" } };
let sessionPending = false;
let vercelEnv: "production" | "preview" = "production";
let vercelGitCommitRef: string | undefined = "main";

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_NETWORK: "Mainnet",
    NEXT_PUBLIC_VERCEL_ENV: vercelEnv,
    NEXT_PUBLIC_VERCEL_GIT_COMMIT_REF: vercelGitCommitRef,
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
  useLocale: () => "en",
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: session, isPending: sessionPending }),
}));

vi.mock("@/lib/clients/core.preferences.browser.client", () => ({
  preferencesBrowserClient: {
    getMyPreferences: (...args: unknown[]) => getMyPreferences(...args),
    patchMyPreferences: (body: unknown) => patchMyPreferences(body),
  },
}));

vi.mock("@/hooks/effects/use-push-preference", () => ({
  usePushPreference: () => ({
    isAccountEnabled,
    isDeviceEnabled,
    isDeviceKnown,
    isSupported,
    isInstallable,
    isBlocked,
    canToggleAccount,
    // The real hook's rule: a session, a browser that can subscribe, and
    // consent already standing.
    canToggleDevice: isSupported === true && !isBlocked && isAccountEnabled,
    isSaving,
    setAccountEnabled,
    setDeviceEnabled,
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

/**
 * Tasks push what waits on the reader, keep finished tasks in the app and
 * stop the rest, which is what Most writes, so that group reads Most. Chat is
 * on Essential. Access requests is a single kind, so it is drawn as a plain
 * row with its channel cells.
 */
const MATRIX = [
  // Core stores an email cell for the categories it mails, so those rows carry
  // three cells rather than two. Every message in a room joined them when its
  // cell went live, off until the reader turns it on, and billing news is the
  // one row Core never mails: Stripe already sends it (SOK-1090, SOK-1142).
  { category: "TASK_ATTENTION", channel: "IN_APP", enabled: true },
  { category: "TASK_ATTENTION", channel: "OS_BANNER", enabled: true },
  { category: "TASK_ATTENTION", channel: "EMAIL", enabled: true },
  { category: "TASK_COMPLETED", channel: "IN_APP", enabled: true },
  { category: "TASK_COMPLETED", channel: "OS_BANNER", enabled: true },
  { category: "TASK_COMPLETED", channel: "EMAIL", enabled: true },
  { category: "TASK_UPDATE", channel: "IN_APP", enabled: true },
  { category: "TASK_UPDATE", channel: "OS_BANNER", enabled: false },
  { category: "TASK_UPDATE", channel: "EMAIL", enabled: true },
  { category: "CHAT_ROOM_MESSAGE", channel: "IN_APP", enabled: false },
  { category: "CHAT_ROOM_MESSAGE", channel: "OS_BANNER", enabled: false },
  { category: "CHAT_ROOM_MESSAGE", channel: "EMAIL", enabled: false },
  { category: "CHAT_MENTION", channel: "IN_APP", enabled: true },
  { category: "CHAT_MENTION", channel: "OS_BANNER", enabled: true },
  { category: "CHAT_MENTION", channel: "EMAIL", enabled: true },
  { category: "CHAT_DIRECT_MESSAGE", channel: "IN_APP", enabled: true },
  { category: "CHAT_DIRECT_MESSAGE", channel: "OS_BANNER", enabled: true },
  { category: "CHAT_DIRECT_MESSAGE", channel: "EMAIL", enabled: true },
  { category: "BILLING_ATTENTION", channel: "IN_APP", enabled: true },
  { category: "BILLING_ATTENTION", channel: "OS_BANNER", enabled: false },
  { category: "BILLING_ATTENTION", channel: "EMAIL", enabled: true },
  { category: "BILLING_UPDATE", channel: "IN_APP", enabled: true },
  { category: "BILLING_UPDATE", channel: "OS_BANNER", enabled: false },
  { category: "SYSTEM", channel: "IN_APP", enabled: true },
  { category: "SYSTEM", channel: "OS_BANNER", enabled: false },
  { category: "SYSTEM", channel: "EMAIL", enabled: true },
  { category: "FOLLOW_UP", channel: "IN_APP", enabled: true },
  { category: "FOLLOW_UP", channel: "OS_BANNER", enabled: false },
  { category: "FOLLOW_UP", channel: "EMAIL", enabled: true },
];

/** The stored matrix as the fake Core holds it, so a write can be read back. */
let current: typeof MATRIX = MATRIX;

function response(notificationPreferences = current) {
  return {
    data: {
      marketingOptIn: true,
      notificationsOptIn: true,
      pushOptIn: isAccountEnabled,
      notificationPreferences,
    },
  };
}

/** Held so a test can write into the same cache the page reads. */
let queryClient: QueryClient;

/**
 * The marketing switch lives above this component, and the page hands its
 * value back down. This host writes the way the account page writes: it
 * paints the new value and reports it to the caller.
 */
function AccountHost() {
  const [news, setNews] = useState(marketing);

  return (
    <NotificationKinds
      news={{
        enabled: news,
        saving: marketingSaving,
        onChange: (next: boolean) => {
          setMarketing(next);
          setNews(next);
        },
      }}
    />
  );
}

function renderKinds(notificationPreferences = MATRIX) {
  current = notificationPreferences;

  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(getMyPreferencesQueryKey("user_1"), response());

  return render(
    <QueryClientProvider client={queryClient}>
      <AccountHost />
    </QueryClientProvider>,
  );
}

/** Renders with the read still out, the way a first visit meets the page. */
function renderPending() {
  getMyPreferences.mockReturnValue(new Promise(() => {}));
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AccountHost />
    </QueryClientProvider>,
  );
}

/** Renders with the read refused, the way a Core that is down meets it. */
function renderFailed() {
  getMyPreferences.mockRejectedValue(new Error("core_down"));
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AccountHost />
    </QueryClientProvider>,
  );
}

function lastWrite() {
  const calls = patchMyPreferences.mock.calls;
  return calls[calls.length - 1][0].notificationPreferences;
}

function written(category: string, channel: string) {
  return lastWrite().find(
    (cell: { category: string; channel: string }) =>
      cell.category === category && cell.channel === channel,
  )?.enabled;
}

/**
 * Opens every row that is still folded.
 *
 * The cells live inside the fold now, so a test that reaches for one means
 * the row it is in. The accessors below open it rather than every test
 * spelling out the press that gets there, and a test about the folded state
 * never asks for a cell and so never opens anything.
 *
 * Only the rows: a group's answer is a menu, and its trigger reports itself
 * closed the same way a folded row does.
 */
function openFolds() {
  for (const trigger of screen.queryAllByRole("button", { expanded: false })) {
    if (trigger.dataset.slot === "collapsible-trigger") {
      fireEvent.click(trigger);
    }
  }
}

/** Translations are mocked to the key, so the aria-label is key plus values. */
function stops(kind: string) {
  const name = `deliveryAriaLabel ${kind}`;

  if (!screen.queryByRole("group", { name })) {
    openFolds();
  }

  return screen.getByRole("group", { name });
}

/**
 * A group's one control: the situation its cells are in.
 *
 * Its own word is its name, and the group it belongs to is its description,
 * so four of them on a page are told apart by the group rather than by the
 * word they happen to be showing.
 */
function presetButton(group: string) {
  return screen.getByRole("button", {
    description: `presetAriaLabel ${group}`,
  });
}

/** The situations that group offers, once its menu is open. */
async function openPresets(group: string) {
  const user = userEvent.setup();
  await user.click(presetButton(group));

  return screen.findByRole("menu");
}

/**
 * One situation in an open menu.
 *
 * Named by its own word, which is followed by the sentence under it and by
 * the kinds it stops, so the match is anchored to where the name ends.
 */
function presetItem(name: string) {
  return screen.getByRole("menuitemradio", { name: new RegExp(`^${name} `) });
}

async function pickPreset(group: string, name: string) {
  const user = userEvent.setup();
  await openPresets(group);
  await user.click(presetItem(name));
}

/** The way into the rows, under the situations rather than among them. */
function customItem() {
  return screen.getByRole("menuitem", { name: /^presetCustom / });
}

/** The cells carry an icon, so each one names its own channel and kind. */
function cellFor(kind: string, channel: string) {
  return within(stops(kind)).getByRole("button", {
    name: `channelCellLabel ${channel} ${kind}`,
  });
}

async function toggle(kind: string, channel: string) {
  const user = userEvent.setup();
  await user.click(cellFor(kind, channel));
}

/** The email cell sits in the row, in the same group as the channels. */
function emailCell(kind: string) {
  return within(stops(kind)).getByRole("button", {
    name: new RegExp(
      `^(channelCellLabel channelEmail|channelEmailExternalLabel) ${kind}$`,
    ),
  });
}

/** The marketing row, which names itself rather than naming a kind. */
function newsRow() {
  if (!screen.queryByRole("group", { name: "newsDeliveryAriaLabel" })) {
    openFolds();
  }

  return screen.getByRole("group", { name: "newsDeliveryAriaLabel" });
}

/** What a screen reader reads out after the control's own name. */
function describedBy(element: HTMLElement) {
  const id = element.getAttribute("aria-describedby");

  return id ? document.getElementById(id)?.textContent : undefined;
}

/**
 * A row can carry more than one region. Read together, so an assertion says
 * the row spoke once and says what it said, whichever of them holds the
 * sentence.
 */
function spoken(row: HTMLElement) {
  return within(row)
    .getAllByRole("status")
    .map((region) => region.textContent)
    .join("");
}

/**
 * The row's own trigger, which is the one thing that reports whether the group
 * stands open. Read it before reaching for a cell: the cell accessors open
 * every folded row to find one.
 */
function groupTrigger(group: string) {
  return screen.getByRole("button", { name: new RegExp(`^${group}`) });
}

/** The expanded panel owned by one row. */
/**
 * The head over the rows that answer on the card, which stands whatever is
 * open. A group that opens draws a head of its own inside its fold.
 */
function rowsHead() {
  const head = screen
    .getAllByRole("group", { name: "channelsLegendLabel" })
    .find((group) => !group.closest('[data-slot="collapsible-content"]'));

  if (!head) {
    throw new Error("No head over the rows on the card.");
  }

  return head;
}

function fold(group: string) {
  const row = groupTrigger(group).closest('[data-slot="collapsible"]');

  if (!(row instanceof HTMLElement)) {
    throw new Error(`No fold found for ${group}`);
  }

  return row;
}

async function openGroup(group: string) {
  const user = userEvent.setup();
  await user.click(groupTrigger(group));
}

describe("NotificationKinds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // `clearAllMocks` takes the calls and leaves the implementations behind.
    // The pending and the failed render each hand this one an answer of their
    // own, a promise that never settles and a rejection, and either of them
    // stood for every test that ran after it.
    getMyPreferences.mockReset();
    // A refetch of the seeded read answers with what Core holds.
    getMyPreferences.mockImplementation(async () => response());
    isAccountEnabled = true;
    isDeviceEnabled = true;
    isDeviceKnown = true;
    isSupported = true;
    isInstallable = false;
    isBlocked = false;
    isSaving = false;
    canToggleAccount = true;
    marketing = false;
    marketingSaving = false;
    session = { user: { id: "user_1" } };
    sessionPending = false;
    vercelEnv = "production";
    vercelGitCommitRef = "main";
    current = MATRIX;
    // Echoing the write back matters: a mock that always answers with the
    // original matrix would undo every optimistic paint, and a control that
    // never settles would look identical to one that writes nothing.
    patchMyPreferences.mockImplementation(
      (body: { notificationPreferences: typeof MATRIX }) => {
        current = current.map((cell) => {
          const next = body.notificationPreferences.find(
            (candidate) =>
              candidate.category === cell.category &&
              candidate.channel === cell.channel,
          );

          return next ? { ...cell, enabled: next.enabled } : cell;
        });

        return Promise.resolve(response());
      },
    );
    setAccountEnabled.mockResolvedValue(true);
    setDeviceEnabled.mockResolvedValue(undefined);
  });

  it("marks where each kind arrives, and says what each group is set to", () => {
    renderKinds();

    // Read before any cell: the groups answer while every row is still folded,
    // and the cell accessors open the rows to reach a cell.
    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "false");
    expect(presetButton("groupTask")).toHaveTextContent("presetMost");
    expect(presetButton("groupChat")).toHaveTextContent("presetEssential");

    expect(cellFor("kindSystem", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(cellFor("kindSystem", "channelPush")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /**
   * The promise the whole redesign rests on: the word on the button is true of
   * the rows under it. One cell off the situation, and the button says so.
   */
  it("leaves the situation for Custom when a single cell is set by hand", async () => {
    renderKinds();

    expect(presetButton("groupChat")).toHaveTextContent("presetEssential");

    await toggle("kindChatMention", "channelPush");

    await waitFor(() => {
      expect(presetButton("groupChat")).toHaveTextContent("presetCustom");
    });
  });

  it("offers a group the situations it can be in", async () => {
    renderKinds();

    const menu = await openPresets("groupTask");

    // The same elements in the same order, loudest first: the list reads down
    // from the device to Sokosumi to nothing.
    expect(within(menu).getAllByRole("menuitemradio")).toEqual([
      presetItem("presetMost"),
      presetItem("presetEssential"),
      presetItem("presetAppOnly"),
      presetItem("presetOff"),
    ]);
  });

  /**
   * What Core answers for an account that has stored nothing: every row on in
   * Sokosumi except the rooms, and no row on the device. It is written out
   * here rather than imported, because the point is that the two agree.
   *
   * Every group has to open on a word. A default that matched no situation
   * would tell a reader who has touched nothing that they set their
   * notifications by hand.
   */
  it("opens every group on a situation for an account that stored nothing", () => {
    renderKinds(
      MATRIX.map((cell) => ({
        ...cell,
        enabled:
          cell.channel === "IN_APP" && cell.category !== "CHAT_ROOM_MESSAGE",
      })),
    );

    expect(presetButton("groupTask")).toHaveTextContent("presetAppOnly");
    expect(presetButton("groupChat")).toHaveTextContent("presetAppOnly");
  });

  /**
   * Every situation is written as the whole group. Missing a kind, its
   * sentence names a row that is not on screen, and two of them can come to
   * write the same cells, so the answer would show a word nobody picked.
   */
  it("offers no situation for a group Core answered in part", () => {
    renderKinds(MATRIX.filter((cell) => cell.category !== "CHAT_ROOM_MESSAGE"));

    expect(
      screen.queryByRole("button", {
        description: "presetAriaLabel groupChat",
      }),
    ).toBeNull();
    // The rows still answer for themselves, one kind at a time.
    expect(cellFor("kindChatMention", "channelPush")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  /** One press of one situation writes every kind of the group. */
  it("writes the whole group from one situation", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetOff");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(lastWrite()).toHaveLength(9);
    expect(written("CHAT_MENTION", "IN_APP")).toBe(false);
    // A situation is about Sokosumi and the device. The inbox stays as the
    // reader set it, so Off does not switch their emails off without saying:
    // every email cell the group holds rides along as it was, the room's
    // off one with the other two (SOK-1142).
    expect(written("CHAT_MENTION", "EMAIL")).toBe(true);
    expect(written("CHAT_ROOM_MESSAGE", "EMAIL")).toBe(false);
    expect(presetButton("groupChat")).toHaveTextContent("presetOff");
  });

  /**
   * The write is refused where it is asked for. The answer opens as it always
   * does, because the menu still holds Custom and Custom is not a write; the
   * situations under it are the four the second press would go to, and those
   * are the ones the browser refuses.
   */
  it("refuses the second situation while a write is in flight", async () => {
    const user = userEvent.setup();
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await pickPreset("groupChat", "presetOff");

    const answer = presetButton("groupChat");
    expect(answer).toBeEnabled();
    expect(answer).not.toHaveAttribute("aria-disabled");

    await user.click(answer);
    await waitFor(() => {
      expect(presetItem("presetMost")).toHaveAttribute("aria-disabled", "true");
    });

    await user.click(presetItem("presetMost"));
    expect(patchMyPreferences).toHaveBeenCalledTimes(1);
  });

  /**
   * Custom is not one of the situations, so it sits under them. It writes
   * nothing: it opens the rows, which is where that state is set.
   */
  it("opens the group from Custom, and writes nothing", async () => {
    const user = userEvent.setup();
    renderKinds();

    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "false");

    await openPresets("groupChat");
    await user.click(customItem());

    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "true");
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  /**
   * A name says how much arrives and how loudly, and the sentence under it
   * says what that means. Which kinds are "the ones that matter" is the one
   * thing neither can say, and it is different in every group, so the ones a
   * situation stops are named under it.
   */
  it("explains every situation it offers, and names the kinds it stops", async () => {
    renderKinds();

    await openPresets("groupTask");

    expect(presetItem("presetMost")).toHaveTextContent("presetTaskMostHint");
    // Which kinds this group sends to the device, named here rather than left
    // to a sentence every group shares.
    expect(presetItem("presetMost")).toHaveTextContent(
      "presetPushesLine kindTaskAttention and kindTaskCompleted",
    );
    // It stops none of them, so it names none.
    expect(presetItem("presetMost")).not.toHaveTextContent("presetStopsLine");
    expect(presetItem("presetEssential")).toHaveTextContent(
      "presetTaskEssentialHint",
    );
    expect(presetItem("presetEssential")).toHaveTextContent(
      "presetPushesLine kindTaskAttention",
    );
    // It pushes none of them, and its own word says where they land instead.
    expect(presetItem("presetAppOnly")).not.toHaveTextContent(
      "presetPushesLine",
    );
    // Off stops all three, and its own word says so.
    expect(presetItem("presetOff")).not.toHaveTextContent("presetStopsLine");
  });

  /**
   * A situation says how much arrives and how loudly, and one press writes
   * both. A reader who asks for all of their tasks in Sokosumi gets the row
   * that was off as well, and no device starts buzzing.
   */
  it("writes where the kinds arrive as well as which of them do", async () => {
    renderKinds();

    await pickPreset("groupTask", "presetAppOnly");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("TASK_UPDATE", "IN_APP")).toBe(true);
    expect(written("TASK_UPDATE", "OS_BANNER")).toBe(false);
    expect(written("TASK_ATTENTION", "IN_APP")).toBe(true);
    expect(written("TASK_ATTENTION", "OS_BANNER")).toBe(false);
  });

  /**
   * Custom reports a state rather than offering one, so it is the fold's own
   * trigger. Pressing it shows the kinds the reader set one by one, which is
   * the only place that state can be read or changed.
   */
  it("opens the group from the Custom item", async () => {
    const user = userEvent.setup();
    // The one task kind that waits on the reader is off and the others are
    // on, which is no situation the presets write.
    renderKinds(
      MATRIX.map((cell) =>
        cell.category === "TASK_ATTENTION" ? { ...cell, enabled: false } : cell,
      ),
    );

    expect(presetButton("groupTask")).toHaveTextContent("presetCustom");
    expect(groupTrigger("groupTask")).toHaveAttribute("aria-expanded", "false");

    await openPresets("groupTask");
    await user.click(customItem());

    expect(groupTrigger("groupTask")).toHaveAttribute("aria-expanded", "true");
    expect(cellFor("kindTaskCompleted", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  /**
   * It opens the rows rather than toggling them. A reader who picked it from
   * a menu asked to see the group, and a second press that closed it again
   * would be the word doing the opposite of what it says.
   */
  it("leaves the group open when Custom is picked twice", async () => {
    const user = userEvent.setup();
    renderKinds();

    await openPresets("groupChat");
    await user.click(customItem());
    await openPresets("groupChat");
    await user.click(customItem());

    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "true");
  });

  /**
   * A group of one is drawn as its kind, with its channels. Its presets would
   * be those same channels under other names.
   */
  /**
   * It is the way into the kinds, not only a report on them. A group that
   * sits on an answer still offers it, so a reader who wants one kind
   * different does not have to find the chevron to say so.
   */
  it("offers the way in from a group that is on a situation", async () => {
    const user = userEvent.setup();
    renderKinds();

    expect(presetButton("groupChat")).toHaveTextContent("presetEssential");
    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "false");

    await openPresets("groupChat");
    await user.click(customItem());

    expect(groupTrigger("groupChat")).toHaveAttribute("aria-expanded", "true");
    expect(cellFor("kindChatMention", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("leaves a single kind with its channel cells", () => {
    renderKinds();

    expect(
      screen.queryByRole("toolbar", { name: "presetAriaLabel kindSystem" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        description: "presetAriaLabel kindSystem",
      }),
    ).toBeNull();
    expect(stops("kindSystem")).toBeInTheDocument();
  });

  /**
   * The rows that answer on the card have a head directly over them, ruled
   * off like any other row of the box: a line of loose words over the cells
   * reads as something that fell off the row above. Directly over them, so
   * the first of them is the row under the rule, and at the top of a box of
   * their own, so it is not read as a head over the groups that fold.
   */
  it("heads the rows that answer on the card, directly above them", () => {
    renderKinds();

    const band = rowsHead().parentElement;
    const box = band?.parentElement;

    expect(box).toHaveClass("divide-y", "rounded-lg", "border");
    expect(
      within(band?.nextElementSibling as HTMLElement).getByRole("group", {
        name: "deliveryAriaLabel kindSystem",
      }),
    ).toBeInTheDocument();
    // The top edge of a box of its own, so it heads nothing but the rows
    // under it: the groups that fold stand in the box before it.
    expect(box?.firstElementChild).toBe(band);
    expect(box?.querySelector('[data-slot="collapsible"]')).toBeNull();
    expect(box?.previousElementSibling).toContainElement(
      groupTrigger("groupChat"),
    );
    expect(box?.previousElementSibling).toHaveClass(
      "overflow-hidden",
      "rounded-lg",
      "border",
    );
    // And the word over the names starts where they do, not at a kind's
    // deeper indent inside a fold.
    const label = within(rowsHead()).getByText("channelsKindLabel");

    expect(label).toHaveClass("pl-6");
    expect(label).not.toHaveClass("@xl:pl-10");
  });

  it("writes both channels of the kind the reader changed", async () => {
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    // Every cell, not only the one pressed: the row says where the kind
    // arrives, so a write states every channel it names.
    expect(lastWrite()).toHaveLength(3);
    expect(written("SYSTEM", "IN_APP")).toBe(false);
    expect(written("SYSTEM", "OS_BANNER")).toBe(false);
    expect(written("SYSTEM", "EMAIL")).toBe(true);
    expect(cellFor("kindSystem", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // The cell that lost its channel is outlined rather than filled.
    expect(cellFor("kindSystem", "channelInApp")).not.toHaveClass(
      "bg-foreground",
    );
    expect(emailCell("kindSystem")).toHaveClass("bg-foreground");
  });

  /**
   * A push that leaves nothing behind cannot be found again once the banner is
   * gone: the feed and the unread count both read the in-app cell. So picking
   * a push picks the entry with it.
   */
  it("turns the in-app entry on with the push", async () => {
    renderKinds();

    await toggle("kindSystem", "channelInApp");
    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(written("SYSTEM", "OS_BANNER")).toBe(true);
    });
    expect(written("SYSTEM", "IN_APP")).toBe(true);
  });

  /** The same rule the other way: dropping the entry drops the push with it. */
  it("takes the push away with the in-app entry", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.click(screen.getByRole("button", { name: /^groupTask/ }));
    await toggle("kindTaskAttention", "channelInApp");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("TASK_ATTENTION", "IN_APP")).toBe(false);
    expect(written("TASK_ATTENTION", "OS_BANNER")).toBe(false);
  });

  /** Every kind answers the same three questions, in the same three places. */
  /**
   * An opened group is where the reader reads what each kind is. The cells
   * name their kind to a screen reader either way, so nothing else here would
   * notice a grid that lost every visible name and hint.
   */
  it("names every kind of an opened group, and says what it is", async () => {
    renderKinds();

    await openGroup("groupTask");

    for (const kind of ["kindTaskAttention", "kindTaskUpdate"]) {
      expect(screen.getByText(kind)).toBeInTheDocument();
      expect(screen.getByText(`${kind}Hint`)).toBeInTheDocument();
    }
  });

  it("gives every kind the whole row of channels", async () => {
    renderKinds();

    await openGroup("groupChat");

    for (const kind of [
      "kindChatRoomMessage",
      "kindChatMention",
      "kindChatDirectMessage",
    ]) {
      expect(within(stops(kind)).getAllByRole("button")).toHaveLength(3);
    }
  });

  /**
   * The head and the cells under it are two right-aligned lines, so they line
   * up only while both hold the same width. Left to their own widths, the
   * words sat wherever they ended and named no column at all.
   *
   * The width itself is not the invariant. That the head and its column agree
   * on one is, and the column has two: a phone's and the one it takes once
   * there is room. A prefix match on `w-` reads the first and never sees
   * `@xl:w-18`, so the wide layout could drift with nothing watching.
   */
  it("gives a column name the width of the cells it names", async () => {
    renderKinds();
    await openGroup("groupTask");

    const widths = (element: Element | null | undefined) =>
      [...(element?.classList ?? [])].filter((name) => /(^|:)w-/.test(name));

    for (const [channel, kind] of [
      ["channelInApp", "kindTaskAttention"],
      ["channelPush", "kindTaskAttention"],
    ]) {
      const head = within(fold("groupTask")).getByRole("button", {
        name: channel,
      });
      const track = cellFor(kind, channel).parentElement;

      expect(widths(head)).not.toHaveLength(0);
      expect(widths(track)).toEqual(widths(head));
    }
  });

  /**
   * A row's name is a title over a longer line of the same size. At one
   * weight the two are told apart by colour alone, so the name takes the
   * weight, and a kind inside an open group does not.
   */
  it("gives a group's name the weight and leaves its kinds without it", async () => {
    renderKinds();

    expect(
      within(groupTrigger("groupChat")).getByText("groupChat"),
    ).toHaveClass("font-medium");

    await openGroup("groupChat");

    expect(screen.getByText("kindChatMention")).not.toHaveClass("font-medium");
  });

  /**
   * A group of one kind is that kind, and a fold around it hid one row of
   * cells behind a click. So its cells stand on the row, where a reader
   * scanning the card sees every answer without opening anything.
   */
  it("answers a group of one on its own row, with nothing to open", () => {
    renderKinds();

    const triggers = screen
      .queryAllByRole("button")
      .filter((button) => button.dataset.slot === "collapsible-trigger");

    for (const kind of ["kindSystem", "kindFollowUp"]) {
      // Found without opening anything: `getByRole` rather than `stops`,
      // which would open every fold first and pass either way.
      expect(
        screen.getByRole("group", { name: `deliveryAriaLabel ${kind}` }),
      ).toBeInTheDocument();
      expect(
        triggers.some((trigger) => trigger.textContent?.startsWith(kind)),
      ).toBe(false);
    }
    // The groups of several kinds still fold.
    expect(groupTrigger("groupChat")).toHaveAttribute(
      "data-slot",
      "collapsible-trigger",
    );
  });

  /**
   * Whether a row folds is decided by what the group is made of, not by how
   * much of it Core answered. A Tasks group Core answered one kind of is still
   * Tasks, in its place above the head, not a row among the ones under it.
   */
  it("keeps a group Core answered in part as a fold in its place", () => {
    renderKinds(
      MATRIX.filter(
        (cell) =>
          cell.category !== "TASK_COMPLETED" && cell.category !== "TASK_UPDATE",
      ),
    );

    const task = groupTrigger("groupTask");
    const band = rowsHead().parentElement!;

    expect(task).toHaveAttribute("data-slot", "collapsible-trigger");
    expect(
      task.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // And only there: its one kind is not drawn a second time as a row on the
    // card. Closed, the fold holds nothing.
    expect(
      screen.queryByRole("group", {
        name: "deliveryAriaLabel kindTaskAttention",
      }),
    ).toBeNull();
  });

  /**
   * Every row of the box starts its name at one edge and ends its answer at
   * another, whether it folds or not, and the head over the rows on the card
   * is drawn as a band of the box, padded like the rows under it.
   */
  it("lines the rows on the card up with the rows that fold", async () => {
    renderKinds();

    const flatName = screen.getByText("kindSystem");
    const band = rowsHead().parentElement!;

    expect(flatName).toHaveClass("font-medium");
    expect(flatName.parentElement).toHaveClass("pl-6");
    expect(
      screen.getByRole("group", { name: "deliveryAriaLabel kindSystem" })
        .parentElement,
    ).toHaveClass("self-end", "@xl:self-auto");
    expect(band).toHaveClass("bg-card-background", "px-4");

    // Inside an open group the names sit a step deeper, under the group's
    // own, and the word over them starts there too.
    await openGroup("groupChat");

    const foldHead = within(fold("groupChat")).getByRole("group", {
      name: "channelsLegendLabel",
    });

    expect(within(foldHead).getByText("channelsKindLabel")).toHaveClass(
      "@xl:pl-10",
    );
    expect(screen.getByText("kindChatMention").parentElement).toHaveClass(
      "@xl:pl-10",
    );
  });

  /**
   * The marketing row needs only its email switch while the matrix loads.
   */
  it("shows only the marketing email switch before the groups arrive", () => {
    renderPending();

    expect(screen.queryByText("channelInApp")).not.toBeInTheDocument();
    expect(screen.queryByText("channelPush")).not.toBeInTheDocument();
    expect(within(newsRow()).getAllByRole("button")).toHaveLength(1);
    expect(
      screen.getByRole("group", { name: "newsDeliveryAriaLabel" }),
    ).toBeInTheDocument();
    expect(
      screen
        .queryAllByRole("button")
        .some((button) => button.dataset.slot === "collapsible-trigger"),
    ).toBe(false);
  });

  /**
   * A preset answers for all three columns at once, so it spans all three,
   * and every answer down the box, preset or cells, is one width at one edge.
   * Sized to its word, the presets stood at three widths.
   *
   * Pinned to the shared constant rather than to its value, so a width typed
   * straight onto the trigger fails here even when it happens to match today.
   */
  it("spans the preset across the three columns it answers for", () => {
    renderKinds();

    /** Every `w-` on an element, keyed by the variant it applies at. */
    const widths = (classes: string) =>
      Object.fromEntries(
        classes
          .split(" ")
          .map((name) => /^(?:(.+):)?w-(\d+)$/.exec(name))
          .filter((found) => found !== null)
          .map((found) => [found[1] ?? "base", Number(found[2])]),
      );

    const track = widths(CELL_TRACK);
    const span = widths(CELL_TRACK_SPAN);
    const trigger = screen.getAllByRole("button", { name: /preset/i })[0];

    // Three tracks and the two `gap-2` between them, in Tailwind's own units.
    // Computed rather than compared to CELL_TRACK_SPAN's own text, so a track
    // that widens and a span that does not is a failure here.
    expect(Object.keys(span).sort()).toEqual(Object.keys(track).sort());
    for (const [variant, columns] of Object.entries(track)) {
      expect(span[variant]).toBe(columns * 3 + 2 * 2);
    }
    expect(widths(trigger!.className)).toEqual(span);
    // Below `@xl` the row stacks, so the preset only stands under the three
    // names if it is pushed to the end of the column it drops into.
    expect(trigger!.parentElement).toHaveClass("self-end", "@xl:self-auto");
  });

  /**
   * The rows have a heading of their own, under the card's. A reader moving
   * by heading passes the card's title and would otherwise land in the middle
   * of thirty cells with nothing having named them.
   */
  it("heads the groups with a heading", () => {
    renderKinds();

    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "kindsTitle",
    );
  });

  /**
   * The legend is the head of the grid, so a panel opening downwards covers
   * the first rows of cells under it: 288px of sentences over the very
   * switches the reader opened the panel to understand.
   *
   * Read off the side Radix resolved rather than off the prop, so a later
   * change that moves the panel back under the name fails here.
   */
  it("opens a column's explanation above the name", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.hover(
      within(rowsHead()).getByRole("button", { name: "channelPush" }),
    );

    const panel = await screen.findByText("channelPushHint");

    expect(panel.closest("[data-slot='popover-content']")).toHaveAttribute(
      "data-side",
      "top",
    );
  });

  /**
   * The panel sits 4px off the name it explains, so the move towards it
   * leaves the name first. Closing on that would put three sentences where a
   * mouse can see them and never reach them.
   */
  it("holds a column's explanation open under the pointer", async () => {
    const user = userEvent.setup();
    renderKinds();

    const name = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    await user.hover(name);

    const panel = await screen.findByText("channelPushHint");

    // The move across the gap, in the order a browser sends it: the name is
    // left before the panel is reached.
    await user.unhover(name);
    await user.hover(panel);

    // Past the wait the leave started, which the arrival here called off.
    await act(async () => {
      await new Promise((settle) => setTimeout(settle, 300));
    });

    expect(screen.getByText("channelPushHint")).toBeInTheDocument();
  });

  /**
   * And it does close. A panel that waits for a pointer that never comes back
   * would stand over the rows until something else took it away.
   */
  it("closes a column's explanation once the pointer is gone", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.hover(
      within(rowsHead()).getByRole("button", { name: "channelPush" }),
    );
    await screen.findByText("channelPushHint");

    await user.unhover(
      within(rowsHead()).getByRole("button", { name: "channelPush" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("channelPushHint")).toBeNull();
    });
  });

  /**
   * A press that arrives with the pointer is refused, so the pointer does not
   * shut what it has just opened. That refusal is the pointer's alone: once
   * the panel the pointer opened has gone, the name has to answer a press
   * again, and Enter and Space are the only way in that a keyboard has.
   */
  it("opens a column's explanation from the keyboard after a hover", async () => {
    const user = userEvent.setup();
    renderKinds();

    const name = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    await user.hover(name);
    await screen.findByText("channelPushHint");
    await user.unhover(name);

    await waitFor(() => {
      expect(screen.queryByText("channelPushHint")).toBeNull();
    });

    name.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByText("channelPushHint")).toBeInTheDocument();
  });

  /**
   * The names sit next to each other, and a panel is 288px wide over a column
   * 72px wide. Each name closing on its own wait, a pointer crossing the row
   * left one panel counting down under the next one, and for that moment the
   * rows were behind two boxes saying different things.
   *
   * Read on the row's state rather than on the frame: a browser still plays
   * the outgoing panel's exit, and this asks that it has been told to go.
   */
  it("shows one column's explanation at a time", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.hover(
      within(rowsHead()).getByRole("button", { name: "channelInApp" }),
    );
    await screen.findByText("channelInAppHint");

    await user.hover(
      within(rowsHead()).getByRole("button", { name: "channelPush" }),
    );

    // Read at once, and not after the wait: the point is that the panel moves
    // with the pointer rather than that the old one goes away eventually.
    expect(screen.queryByText("channelInAppHint")).toBeNull();
    expect(await screen.findByText("channelPushHint")).toBeInTheDocument();
  });

  it("clears pointer ownership when another explanation takes the panel", async () => {
    const user = userEvent.setup();
    renderKinds();

    const inApp = within(rowsHead()).getByRole("button", {
      name: "channelInApp",
    });
    const push = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    await user.hover(inApp);
    await screen.findByText("channelInAppHint");
    await user.hover(push);
    await screen.findByText("channelPushHint");

    inApp.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByText("channelInAppHint")).toBeInTheDocument();
  });

  /**
   * A panel opened with Enter holds the caret, and Radix hands it back to the
   * name as the panel goes. That name is outside the panel the pointer has
   * just arrived at, and a panel that dismissed on focus leaving closed itself
   * in the same breath it opened.
   */
  it("keeps the hovered explanation open over a keyboard-opened one", async () => {
    const user = userEvent.setup();
    renderKinds();

    within(rowsHead()).getByRole("button", { name: "channelInApp" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByText("channelInAppHint");

    await user.hover(
      within(rowsHead()).getByRole("button", { name: "channelPush" }),
    );

    await act(async () => {
      await new Promise((settle) => setTimeout(settle, 300));
    });

    expect(screen.getByText("channelPushHint")).toBeInTheDocument();
  });

  /**
   * Hovering a word must not take the caret. Radix gives focus back to the
   * trigger on every close, and after a hover there is nothing to give back:
   * the ring would land on a word the reader only passed over, and a scrolled
   * page would jump back to the legend to show it.
   */
  it("leaves the caret where it was after a hovered explanation closes", async () => {
    const user = userEvent.setup();
    renderKinds();

    const name = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    await user.hover(name);
    await screen.findByText("channelPushHint");
    await user.unhover(name);

    await waitFor(() => {
      expect(screen.queryByText("channelPushHint")).toBeNull();
    });

    expect(document.activeElement).not.toBe(name);
  });

  /**
   * And it does go back when it was taken. A reader who opened the panel with
   * Enter is in it; closing it without handing the caret back would drop them
   * at the top of the page.
   */
  it("gives the caret back to the name when Escape closes the explanation", async () => {
    const user = userEvent.setup();
    renderKinds();

    const name = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    name.focus();
    await user.keyboard("{Enter}");
    await screen.findByText("channelPushHint");

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByText("channelPushHint")).toBeNull();
    });

    expect(document.activeElement).toBe(name);
  });

  /**
   * The panel sits below the name rather than over it, so a mouse on its way
   * anywhere crosses a word the reader is already reading from. Reading that
   * as a hover would hand the caret to the body on the way out.
   */
  it("gives the caret back after the pointer crosses a keyboard-opened name", async () => {
    const user = userEvent.setup();
    renderKinds();

    const name = within(rowsHead()).getByRole("button", {
      name: "channelPush",
    });

    name.focus();
    await user.keyboard("{Enter}");
    await screen.findByText("channelPushHint");

    await user.hover(name);
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByText("channelPushHint")).toBeNull();
    });

    expect(document.activeElement).toBe(name);
  });

  /**
   * The page draws a legend per open group and one over the rows on the card,
   * so a pointer sweeping down a column crosses one head's names and then the
   * next. Two panels
   * 288px wide standing over the rows they explain is what the shared state
   * exists to stop, and a group boundary is not a reason for it to stop
   * working.
   */
  it("shows one explanation at a time across two open groups", async () => {
    const user = userEvent.setup();
    renderKinds();

    await openGroup("groupTask");
    await openGroup("groupChat");

    const names = screen.getAllByRole("button", { name: "channelPush" });
    expect(names).toHaveLength(3);

    await user.hover(names[0]!);
    await screen.findByText("channelPushHint");
    await user.hover(names[1]!);

    expect(screen.queryAllByText("channelPushHint")).toHaveLength(1);
  });

  it("puts the channel legend inside each expanded section", async () => {
    renderKinds();

    // Closed, the only head is the one over the rows on the card.
    expect(
      screen.getAllByRole("group", { name: "channelsLegendLabel" }),
    ).toEqual([rowsHead()]);

    for (const group of ["groupTask", "groupChat"]) {
      await openGroup(group);
      expect(
        within(fold(group)).getByRole("group", {
          name: "channelsLegendLabel",
        }),
      ).toBeInTheDocument();
    }
  });

  /**
   * Every cell names its own channel, so a column's name is said once, by the
   * control that explains it. Read out again as loose text, the group would
   * say "In app" before the reader reached a control. The same holds for the
   * sentence a dead cell is described by: in the tree as well, it is read
   * twice.
   */
  it("names each column once and keeps the dead hints out of the tree", async () => {
    isBlocked = true;
    renderKinds();

    // Every column, not just the first: a head that went missing entirely
    // would leave the eye a nameless column and read as nothing at all.
    for (const channel of ["channelInApp", "channelPush", "channelEmail"]) {
      const heads = screen.getAllByText(channel);

      expect(heads).toHaveLength(1);
      expect(heads[0]?.tagName).toBe("BUTTON");
    }

    // Hidden hints describe controls without repeating as separate text.
    const described = [cellFor("kindSystem", "channelPush")];

    for (const cell of described) {
      const hintId = cell.getAttribute("aria-describedby");

      expect(hintId).not.toBeNull();
      expect(document.getElementById(hintId ?? "")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
    }
  });

  /**
   * Every cell is a button inside a card that may one day sit in a form. Left
   * to the default, each one is a submit button: a press would send the form
   * rather than write the preference, and the page would navigate away.
   */
  it("presses without submitting anything", async () => {
    renderKinds();

    await openGroup("groupTask");

    const cells = screen
      .getAllByRole("button")
      .filter((button) => button.className.includes("size-8"));

    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell).toHaveAttribute("type", "button");
    }
  });

  /**
   * A description that names an element nobody rendered is read as nothing,
   * and the cell that carries it is the one cell of its row a reader meets
   * with no explanation. Radix writes one of these on every tooltip trigger
   * the moment it opens, whether or not the tooltip has any content, so this
   * walks the card with every cell open as well as at rest.
   */
  it("describes only the cells that need more than their name", async () => {
    isBlocked = true;
    renderKinds();

    openFolds();

    const cells = screen
      .getAllByRole("button")
      .filter((button) => button.className.includes("size-8"));

    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      const id = cell.getAttribute("aria-describedby");

      // A description that points at nothing is worse than none: a reader is
      // told there is more and then hears silence.
      if (id) {
        expect(document.getElementById(id)).not.toBeNull();
      }
    }

    // A blocked push and the marketing email switch retain their descriptions.
    expect(describedBy(cellFor("kindSystem", "channelPush"))).toContain(
      "pushBlockedHint",
    );
    expect(
      describedBy(
        within(newsRow()).getByRole("button", {
          name: "marketingEmailsTitle",
        }),
      ),
    ).toBe("marketingEmailsDescription");
  });

  /**
   * The push column's reason belongs to the push cell. Given to the row, the
   * In-app cell would tell a reader their browser is blocked from showing
   * banners, about a channel that never leaves the page.
   */
  it("keeps the push reason off the cells beside it", async () => {
    isBlocked = true;
    renderKinds();

    expect(describedBy(cellFor("kindSystem", "channelPush"))).toBe(
      "channelPushHint pushBlockedHint pushOtherDevicesHint",
    );
    expect(describedBy(cellFor("kindSystem", "channelInApp"))).toBeUndefined();
  });

  /**
   * A polite region is how the sentence reaches a reader who cannot see the
   * row. Silenced, every announcement test here still passes on the text in
   * the DOM, and no reader ever hears it.
   */
  it("speaks its sentences politely", async () => {
    renderKinds();

    await openGroup("groupTask");

    const regions = screen.getAllByRole("status");

    expect(regions.length).toBeGreaterThan(0);
    for (const region of regions) {
      expect(region).toHaveAttribute("aria-live", "polite");
    }
  });

  /**
   * The cells stay in the tree while a write is in flight, and say they are
   * busy. Dimming is the same answer for the eye, and the card's own comment
   * promises it.
   */
  it("dims a cell whose write is in flight", async () => {
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    await waitFor(() => {
      expect(cellFor("kindSystem", "channelInApp").className).toContain(
        "opacity-50",
      );
    });
  });

  it("lets the reader enable email for task updates", async () => {
    // The row starts off rather than appended a second time: the stored
    // matrix already carries a cell for it, and the first one wins.
    renderKinds(
      MATRIX.map((cell) =>
        cell.category === "TASK_UPDATE" && cell.channel === "EMAIL"
          ? { ...cell, enabled: false }
          : cell,
      ),
    );
    const control = emailCell("kindTaskUpdate");
    expect(control).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.setup().click(control);
    await waitFor(() =>
      expect(patchMyPreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          notificationPreferences: expect.arrayContaining([
            expect.objectContaining({
              category: "TASK_UPDATE",
              channel: "EMAIL",
              enabled: true,
            }),
          ]),
        }),
      ),
    );
  });

  /**
   * The one row whose email arrives anyway, from Stripe. Drawn on, because
   * that is what it says, and pressable nowhere, because there is nothing
   * here to configure (SOK-1142).
   */
  it("marks a kind somebody else mails, and presses nowhere", async () => {
    const user = userEvent.setup();
    renderKinds();

    const external = emailCell("kindBillingUpdate");

    // Reachable by keyboard rather than dropped from the tab order, so a
    // reader who never uses a mouse still learns email is one of the places a
    // notification can arrive.
    expect(external).toHaveAttribute("aria-disabled", "true");
    expect(external).toBeEnabled();
    expect(external).toHaveAttribute(
      "aria-label",
      "channelEmailExternalLabel kindBillingUpdate",
    );
    // The reason is in the name and in a description, not in a title a finger
    // never opens. The face is the mail icon drawn on, so the column has no
    // hole in it and the cell says the email arrives.
    expect(external).toHaveTextContent("");
    expect(external.querySelector("svg")).not.toBeNull();
    expect(describedBy(external)).toBe("channelEmailExternalHint");

    await user.click(external);

    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  /**
   * The cell that mails from elsewhere names its own kind. Without that a
   * reader listening to it could not tell which row they had reached.
   */
  it("names the kind in the control that mails from elsewhere", async () => {
    renderKinds();

    openFolds();

    expect(
      screen
        .getAllByRole("button", { name: /^channelEmailExternalLabel/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["channelEmailExternalLabel kindBillingUpdate"]);
  });

  it("offers no email for new mail in a Mailbox, which nobody mails", () => {
    renderKinds([
      ...MATRIX,
      { category: "MAILBOX_NEW_MAIL", channel: "IN_APP", enabled: true },
      { category: "MAILBOX_NEW_MAIL", channel: "OS_BANNER", enabled: false },
    ]);

    expect(
      within(stops("kindMailboxNewMail"))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "channelCellLabel channelInApp kindMailboxNewMail",
      "channelCellLabel channelPush kindMailboxNewMail",
    ]);
  });

  /**
   * The cells read as two independent choices and one moves the other, so a
   * reader who cannot see the row is told where the kind now arrives.
   */
  it("says where a kind arrives after a channel moves its sibling", async () => {
    renderKinds();

    const row = stops("kindSystem");
    expect(within(row).getByRole("status")).toHaveTextContent("");

    await toggle("kindSystem", "channelPush");

    // The push took the in-app entry with it, and the announcement names both
    // rather than only the cell the reader pressed.
    await waitFor(() => {
      expect(within(row).getByRole("status")).toHaveTextContent(
        "channelsAnnounce kindSystem channelInApp, channelPush",
      );
    });

    await toggle("kindSystem", "channelInApp");

    // The entry took the push with it. The email cell is its own choice and
    // stays, so the row still arrives somewhere and the sentence says where.
    await waitFor(() => {
      expect(within(row).getByRole("status")).toHaveTextContent(
        "channelsAnnounce kindSystem channelEmail",
      );
    });
  });

  /**
   * Turning a push on waits on the account consent, which waits on a person.
   * The row still holds the old channels for all of that time, so a region
   * that spoke on the press would read out the state the reader just changed
   * away from, in the one case it exists for.
   */
  it("says nothing until the write that asked for push has landed", async () => {
    isAccountEnabled = false;

    let allowPush: (subscribedHere: boolean) => void = () => {};
    setAccountEnabled.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          allowPush = resolve;
        }),
    );

    renderKinds();

    const row = stops("kindSystem");
    await toggle("kindSystem", "channelPush");

    // The consent still stands. `kindSystem` starts on the in-app entry alone,
    // so a region reading the cache here would announce exactly that.
    expect(within(row).getByRole("status")).toHaveTextContent("");

    allowPush(true);

    await waitFor(() => {
      expect(within(row).getByRole("status")).toHaveTextContent(
        "channelsAnnounce kindSystem channelInApp, channelPush",
      );
    });
  });

  /**
   * A preset writes every row in the group at once, under its own control,
   * which says what it did. A row that spoke again on that write would report
   * one row of three as if it were all that moved.
   *
   * The sentence comes down all the same. A live region speaks when its text
   * changes, so a sentence left standing would both contradict the cells and
   * swallow the next press that lands back on the channels it names.
   */
  it("takes its sentence down when a preset writes the row", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.click(screen.getByRole("button", { name: /^groupChat/ }));
    await toggle("kindChatMention", "channelPush");

    const row = stops("kindChatMention");

    await waitFor(() => {
      expect(within(row).getByRole("status")).toHaveTextContent(
        "channelsAnnounce kindChatMention channelInApp",
      );
    });

    await pickPreset("groupChat", "presetOff");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(2);
    });
    expect(cellFor("kindChatMention", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(within(row).getByRole("status")).toHaveTextContent("");

    // Back to both channels, which is what the row said before the preset.
    // With the old sentence still up this press would say nothing at all.
    await toggle("kindChatMention", "channelPush");

    await waitFor(() => {
      expect(within(row).getByRole("status")).toHaveTextContent(
        "channelsAnnounce kindChatMention channelInApp, channelPush",
      );
    });
  });

  it("sets every kind in a group from the group's own control", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetOff");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    // One request, so the group cannot end up half applied with the reader
    // watching its kinds settle one by one.
    expect(lastWrite()).toHaveLength(9);
    expect(written("CHAT_MENTION", "IN_APP")).toBe(false);
    expect(written("CHAT_DIRECT_MESSAGE", "OS_BANNER")).toBe(false);
  });

  /**
   * The point of the split rows: one press pushes what is addressed to the
   * reader and stops the traffic of a room they happen to be in.
   */
  it("keeps what is essential and stops the rest, in one request", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetEssential");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(lastWrite()).toHaveLength(9);
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(true);
    expect(written("CHAT_ROOM_MESSAGE", "IN_APP")).toBe(false);
    expect(written("CHAT_ROOM_MESSAGE", "OS_BANNER")).toBe(false);
  });

  /**
   * Why the row was split off. A finished task is the result the reader
   * started it for, so it counts as one that matters and stays while the
   * cancellations go quiet.
   */
  it("keeps a finished task in the app when the tasks group quiets down", async () => {
    renderKinds();

    await pickPreset("groupTask", "presetEssential");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("TASK_ATTENTION", "OS_BANNER")).toBe(true);
    expect(written("TASK_COMPLETED", "IN_APP")).toBe(true);
    expect(written("TASK_COMPLETED", "OS_BANNER")).toBe(false);
    expect(written("TASK_UPDATE", "OS_BANNER")).toBe(false);
  });

  /** Between the row that waits on the reader and everything else. */
  it("draws the finished tasks as their own row", async () => {
    renderKinds();

    await openGroup("groupTask");

    expect(
      screen
        .getAllByRole("group", { name: /^deliveryAriaLabel kindTask/ })
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "deliveryAriaLabel kindTaskAttention",
      "deliveryAriaLabel kindTaskCompleted",
      "deliveryAriaLabel kindTaskUpdate",
    ]);
  });

  it("writes the finished row alone when its push is pressed", async () => {
    renderKinds();

    await openGroup("groupTask");
    await toggle("kindTaskCompleted", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(lastWrite()).toHaveLength(3);
    expect(written("TASK_COMPLETED", "OS_BANNER")).toBe(false);
    // The entry stays: dropping the push is not the same as silencing the row.
    expect(written("TASK_COMPLETED", "IN_APP")).toBe(true);
  });

  /**
   * Every message in a room is the one kind that starts off, and one stop
   * turns it on. It lands in Sokosumi and nowhere else, which is the wish the
   * old ladder could not write: it took six cells by hand, because the only
   * stop that dropped the push also dropped the rows nobody waits on.
   */
  it("turns on a kind that was arriving nowhere, where the situation says", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetMost");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("CHAT_ROOM_MESSAGE", "IN_APP")).toBe(true);
    expect(written("CHAT_ROOM_MESSAGE", "OS_BANNER")).toBe(false);
    expect(written("CHAT_MENTION", "IN_APP")).toBe(true);
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(true);
  });

  /**
   * The quiet end of the chat rail leaves the rooms where Core leaves them.
   * An account that has stored nothing is on this word, so a stop that turned
   * every room on would be the reader's first press adding notifications.
   */
  it("leaves the rooms off where the chat situation is the quiet one", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetAppOnly");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("CHAT_ROOM_MESSAGE", "IN_APP")).toBe(false);
    expect(written("CHAT_MENTION", "IN_APP")).toBe(true);
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(false);
  });

  /**
   * A group the reader has silenced holds no channel at all, and asking for
   * it back has to land somewhere. The situation says where, so the group
   * comes back exactly as loud as the word the reader pressed.
   */
  it("turns a silenced group back on where the situation says", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetOff");
    await waitFor(() => {
      expect(presetButton("groupChat")).toHaveTextContent("presetOff");
    });

    await pickPreset("groupChat", "presetMost");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(2);
    });
    expect(written("CHAT_MENTION", "IN_APP")).toBe(true);
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(true);
    expect(written("CHAT_ROOM_MESSAGE", "IN_APP")).toBe(true);
    // Everything is every message in the room, in Sokosumi. No situation puts
    // a room on the device.
    expect(written("CHAT_ROOM_MESSAGE", "OS_BANNER")).toBe(false);
  });

  /**
   * Nobody receives every message in a room today, so the row starts off and
   * the reader turns it on. It is the one row where an untouched account is
   * quieter than the ones around it.
   */
  it("shows every message in a room as off until the reader asks", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.click(screen.getByRole("button", { name: /^groupChat/ }));

    expect(cellFor("kindChatRoomMessage", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(cellFor("kindChatRoomMessage", "channelPush")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await toggle("kindChatRoomMessage", "channelInApp");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(written("CHAT_ROOM_MESSAGE", "IN_APP")).toBe(true);
    expect(written("CHAT_ROOM_MESSAGE", "OS_BANNER")).toBe(false);
  });

  it("keeps the kinds in a group separately selectable", async () => {
    const user = userEvent.setup();
    renderKinds();

    await user.click(screen.getByRole("button", { name: /^groupChat/ }));
    await toggle("kindChatDirectMessage", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(lastWrite()).toHaveLength(3);
    expect(written("CHAT_DIRECT_MESSAGE", "OS_BANNER")).toBe(false);
    expect(written("CHAT_DIRECT_MESSAGE", "IN_APP")).toBe(true);
    expect(written("CHAT_MENTION", "IN_APP")).toBeUndefined();
  });

  it("turns push on from the control that asked for it", async () => {
    isAccountEnabled = false;
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(setAccountEnabled).toHaveBeenCalledWith(true);
    });
  });

  /**
   * The push cells start on and the account opt-in starts off, so a reader who
   * never opened this page has a stored push and no way to receive one. A
   * preset that leaves those cells on is that reader asking for pushes.
   */
  it("asks for push when a preset leaves a stored push on", async () => {
    isAccountEnabled = false;
    renderKinds();

    await pickPreset("groupChat", "presetEssential");

    await waitFor(() => {
      expect(setAccountEnabled).toHaveBeenCalledWith(true);
    });
  });

  /**
   * The cell writes one preference for the account, not one per browser, so a
   * browser that cannot show a push is still where the reader silences or
   * wakes the devices that can. It keeps the press, and says what it will and
   * will not do here.
   */
  it("keeps the push cell working on a browser that cannot push", async () => {
    isSupported = false;
    renderKinds();

    const cell = cellFor("kindSystem", "channelPush");

    expect(cell).toHaveAttribute("aria-pressed", "false");
    expect(describedBy(cell)).toBe(
      "channelPushHint pushUnsupported pushOtherDevicesHint",
    );

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(written("SYSTEM", "OS_BANNER")).toBe(true);
    });
  });

  /**
   * The tooltip is where a cell says what its column means, and the trigger
   * writes its own `aria-describedby` to point at it. A cell that set that
   * attribute itself, to anything at all, would take the sentence away from
   * every reader who cannot see the tooltip open.
   */
  it("leaves an ordinary cell to its name, and explains the column in its section", async () => {
    const user = userEvent.setup();
    renderKinds();

    // Every cell carrying the same sentence would repeat it down the rows.
    // The head over the column says it once.
    expect(cellFor("kindSystem", "channelInApp")).not.toHaveAttribute(
      "aria-describedby",
    );

    await user.click(
      within(rowsHead()).getByRole("button", {
        name: "channelInApp",
      }),
    );

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "channelInAppHint",
    );
  });

  /**
   * Two different states, and the reader can act on one of them: a block is
   * their own setting and reversible, and no browser support is not. Blocked
   * is reported as blocked, and a browser that cannot push at all is told that
   * first, because it can be both.
   */
  it("says which of the two the browser is", async () => {
    const user = userEvent.setup();
    isBlocked = true;
    renderKinds();

    const cell = cellFor("kindSystem", "channelPush");

    expect(describedBy(cell)).toBe(
      "channelPushHint pushBlockedHint pushOtherDevicesHint",
    );

    // The same words a sighted reader gets, from the head over the column
    // rather than from every cell in the blocked column.
    await user.click(
      within(rowsHead()).getByRole("button", {
        name: "channelPush",
      }),
    );

    const explained = await screen.findByRole("dialog");

    expect(explained).toHaveTextContent("channelPushHint");
    expect(explained).toHaveTextContent("pushBlockedHint");
    expect(explained).toHaveTextContent("pushOtherDevicesHint");
  });

  it("says the browser cannot push before it says it is blocked", () => {
    isSupported = false;
    isBlocked = true;
    renderKinds();

    expect(describedBy(cellFor("kindSystem", "channelPush"))).toBe(
      "channelPushHint pushUnsupported pushOtherDevicesHint",
    );
  });

  /**
   * The capability read needs `window`, so it lands after the first paint. An
   * unread answer is not a no: reported as one, every reader on every browser
   * would be told theirs cannot push, for a frame or forever.
   */
  it("says nothing about the browser until the capability read lands", () => {
    isSupported = null;
    renderKinds();

    const cell = cellFor("kindSystem", "channelPush");

    expect(cell).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText("pushUnsupported")).toBeNull();
  });

  /**
   * Consent stands, the cell is on, and this browser was dropped from push
   * behind the reader's back. Left saying what a push is for, the cell would
   * promise one that never arrives, and the reader would have no reason to
   * press the one thing that fixes it.
   */
  it("says when this browser holds no push subscription", () => {
    isDeviceEnabled = false;
    renderKinds();

    expect(describedBy(cellFor("kindSystem", "channelPush"))).toBe(
      "channelPushHint pushUnsubscribedHint pushOtherDevicesHint",
    );
  });

  /**
   * A browser the reader blocked cannot hold a subscription either, and it has
   * its own words: the block is the thing they can act on.
   */
  it("says a browser is blocked before it says it is missing", () => {
    isBlocked = true;
    isDeviceEnabled = false;
    renderKinds();

    expect(describedBy(cellFor("kindSystem", "channelPush"))).toBe(
      "channelPushHint pushBlockedHint pushOtherDevicesHint",
    );
  });

  /**
   * The subscription read needs `window` as well, so it lands after the first
   * paint and every browser reports none until it does. Reported as an answer,
   * a subscribed browser would be told it is missing from push on every load.
   */
  it("says nothing about the subscription until the browser answers", () => {
    isDeviceEnabled = false;
    isDeviceKnown = false;
    renderKinds();

    expect(cellFor("kindSystem", "channelPush")).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  /** Consent withdrawn silences every device, which is the louder answer. */
  it("says nothing about the subscription while consent is off", () => {
    isAccountEnabled = false;
    isDeviceEnabled = false;
    renderKinds();

    expect(cellFor("kindSystem", "channelPush")).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  /**
   * Consent standing does not mean this browser holds a subscription. Signing
   * out drops the subscription and leaves the consent, and clearing site data
   * drops it without telling anyone. The press has to cover that, or the cells
   * sit on and this browser never pushes again, with nothing left to press.
   */
  it("subscribes a browser that lost its subscription", async () => {
    isDeviceEnabled = false;
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(setDeviceEnabled).toHaveBeenCalledWith(true);
    });
    expect(setAccountEnabled).not.toHaveBeenCalled();
  });

  it("requires fresh confirmation for every preview activation attempt", async () => {
    vercelEnv = "preview";
    vercelGitCommitRef = "fix/push-urls";
    isDeviceEnabled = false;
    const confirm = vi.fn().mockReturnValue(false);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      value: confirm,
    });
    renderKinds();

    await toggle("kindSystem", "channelPush");
    await toggle("kindSystem", "channelPush");

    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledWith(
      `previewPushConfirmation fix/push-urls ${window.location.origin}`,
    );
    expect(setDeviceEnabled).not.toHaveBeenCalled();
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  it("confirms before a legacy preview device joins the branch channel", async () => {
    vercelEnv = "preview";
    vercelGitCommitRef = "fix/push-urls";
    isAccountEnabled = false;
    isDeviceEnabled = true;
    const confirm = vi.fn().mockReturnValue(false);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      value: confirm,
    });
    renderKinds();

    await toggle("kindSystem", "channelPush");

    expect(confirm).toHaveBeenCalledOnce();
    expect(setAccountEnabled).not.toHaveBeenCalled();
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  /**
   * The busy flag the rows hold is per kind, so two kinds can ask for push
   * within one write of each other. Both would read the same stale answer,
   * subscribe on top of one another, and the first to finish would release a
   * shared read while the second still ran.
   */
  it("asks for push once while a push write is in flight", async () => {
    isAccountEnabled = false;
    // The write the first press starts, reported the way the hook reports it:
    // busy from the press, and never settling.
    setAccountEnabled.mockImplementation(() => {
      isSaving = true;
      return new Promise(() => {});
    });
    renderKinds();

    // Two kinds whose push is stored off, so each press is a kind asking for
    // one. A press that turned a push off would ask for nothing and prove
    // nothing.
    await openGroup("groupTask");
    await toggle("kindTaskUpdate", "channelPush");

    await waitFor(() => {
      expect(setAccountEnabled).toHaveBeenCalledTimes(1);
    });

    await toggle("kindSystem", "channelPush");

    expect(setAccountEnabled).toHaveBeenCalledTimes(1);
    expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    expect(written("SYSTEM", "OS_BANNER")).toBe(true);
  });

  it("saves the delivery choice while account opt-in is loading", async () => {
    canToggleAccount = false;
    isAccountEnabled = false;
    renderKinds();
    await toggle("kindSystem", "channelPush");
    expect(setAccountEnabled).not.toHaveBeenCalled();
    expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    expect(written("SYSTEM", "OS_BANNER")).toBe(true);
  });

  it("shows the loading bar throughout push activation and prevents another press", async () => {
    isDeviceEnabled = false;
    const user = userEvent.setup();
    const view = renderKinds();
    const button = screen.getByRole("button", { name: "pushBannerAction" });
    await user.click(button);
    expect(setDeviceEnabled).toHaveBeenCalledWith(true);

    isSaving = true;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <AccountHost />
      </QueryClientProvider>,
    );
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toBeEnabled();
    expect(
      button.querySelector('[data-slot="button-loading-bar"]'),
    ).not.toBeNull();
    await user.click(button);
    expect(setDeviceEnabled).toHaveBeenCalledTimes(1);

    isSaving = false;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <AccountHost />
      </QueryClientProvider>,
    );
    expect(button).not.toHaveAttribute("aria-busy");
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(button.querySelector('[data-slot="button-loading-bar"]')).toBeNull();
  });

  it("asks for nothing when the browser already pushes", async () => {
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(setDeviceEnabled).not.toHaveBeenCalled();
    expect(setAccountEnabled).not.toHaveBeenCalled();
  });

  /**
   * A browser that cannot subscribe still has consent to record for the ones
   * that can, and nothing here to subscribe.
   */
  it("does not try to subscribe a browser that cannot push", async () => {
    isAccountEnabled = true;
    isDeviceEnabled = false;
    isSupported = false;
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(setDeviceEnabled).not.toHaveBeenCalled();
  });

  /**
   * The reader is told what the write actually reached, rather than a flat
   * "enabled" that a silent browser would contradict.
   */
  it("says the consent reached the other devices when this one stays out", async () => {
    isAccountEnabled = false;
    setAccountEnabled.mockResolvedValue(false);
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        "pushEnabledOtherDevicesSuccess",
      );
    });
  });

  it("says push is on when the write subscribed this browser", async () => {
    isAccountEnabled = false;
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        "pushEnabledSuccess",
      );
    });
  });

  it("keeps the previous preset until retry activates push and saves the choice", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    const logged = vi.spyOn(console, "error");
    isAccountEnabled = false;
    isDeviceEnabled = false;
    setAccountEnabled.mockRejectedValueOnce(
      new DOMException("private details", "AbortError"),
    );
    renderKinds(
      MATRIX.map((cell) =>
        cell.channel === "OS_BANNER" ? { ...cell, enabled: false } : cell,
      ),
    );

    await pickPreset("groupChat", "presetEssential");

    expect(patchMyPreferences).not.toHaveBeenCalled();
    expect(presetButton("groupChat")).toHaveTextContent("presetAppOnly");
    expect(screen.getByText("pushEnableError")).toBeVisible();
    expect(logged).toHaveBeenCalledWith(
      "Failed to activate push from a delivery control",
      "AbortError",
    );
    logged.mockRestore();

    await userEvent.click(screen.getByRole("button", { name: "pushRetry" }));
    await waitFor(() => expect(patchMyPreferences).toHaveBeenCalledTimes(1));
    expect(setAccountEnabled).toHaveBeenCalledTimes(2);
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(true);
    expect(screen.queryByText("pushEnableError")).toBeNull();
  });

  it("retries a failed device activation from an expanded phone cell", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    isDeviceEnabled = false;
    setDeviceEnabled.mockRejectedValueOnce(new Error("registration failed"));
    renderKinds();
    await openGroup("groupTask");

    await toggle("kindTaskUpdate", "channelPush");
    expect(patchMyPreferences).not.toHaveBeenCalled();
    expect(cellFor("kindTaskUpdate", "channelPush")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await userEvent.click(screen.getByRole("button", { name: "pushRetry" }));
    expect(setDeviceEnabled).toHaveBeenCalledTimes(2);
    expect(written("TASK_UPDATE", "OS_BANNER")).toBe(true);
  });

  it("retries the browser banner without changing the saved channels", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    isDeviceEnabled = false;
    setDeviceEnabled.mockRejectedValueOnce(new Error("registration failed"));
    renderKinds();
    await userEvent.click(
      screen.getByRole("button", { name: "pushBannerAction" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("pushEnableError");
    await userEvent.click(screen.getByRole("button", { name: "pushRetry" }));
    expect(setDeviceEnabled).toHaveBeenCalledTimes(2);
    expect(patchMyPreferences).not.toHaveBeenCalled();
    expect(screen.queryByText("pushRetry")).toBeNull();
  });

  it("discards a failed preset when the reader chooses another delivery", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    isAccountEnabled = false;
    setAccountEnabled.mockRejectedValueOnce(new Error("registration failed"));
    renderKinds();
    await pickPreset("groupChat", "presetMost");
    expect(screen.getByRole("alert")).toHaveTextContent("pushEnableError");
    expect(presetButton("groupChat")).toHaveTextContent("presetEssential");
    expect(patchMyPreferences).not.toHaveBeenCalled();
    await pickPreset("groupChat", "presetAppOnly");
    expect(screen.queryByText("pushRetry")).toBeNull();
    expect(written("CHAT_MENTION", "OS_BANNER")).toBe(false);
  });

  it("drops the old retry when a replacement push preset is declined in preview", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    vercelEnv = "preview";
    isAccountEnabled = false;
    const confirm = vi
      .fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    vi.stubGlobal("confirm", confirm);
    setAccountEnabled.mockRejectedValueOnce(new Error("registration failed"));
    renderKinds();
    await pickPreset("groupChat", "presetMost");
    expect(screen.getByText("pushRetry")).toBeVisible();
    await pickPreset("groupChat", "presetEssential");
    expect(confirm).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
    expect(screen.queryByText("pushRetry")).toBeNull();
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  it("shows permission advice instead of retry after a block, even with no saved push cells", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    isAccountEnabled = false;
    setAccountEnabled.mockRejectedValueOnce(new Error("registration failed"));
    const view = renderKinds(
      MATRIX.map((cell) =>
        cell.channel === "OS_BANNER" ? { ...cell, enabled: false } : cell,
      ),
    );
    await pickPreset("groupChat", "presetMost");
    expect(presetButton("groupChat")).toHaveTextContent("presetAppOnly");
    expect(screen.getByText("pushRetry")).toBeVisible();
    isBlocked = true;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <AccountHost />
      </QueryClientProvider>,
    );
    expect(screen.getByText("pushBannerDeniedBody")).toBeVisible();
    expect(screen.queryByText("pushEnableError")).toBeNull();
    expect(screen.queryByText("pushRetry")).toBeNull();
  });

  it("does not offer another account's failed delivery choice", async () => {
    expectConsole("error", "Failed to activate push from a delivery control");
    isAccountEnabled = false;
    setAccountEnabled.mockRejectedValueOnce(new Error("registration failed"));
    const view = renderKinds();
    await pickPreset("groupChat", "presetMost");
    expect(screen.getByText("pushRetry")).toBeVisible();
    session = { user: { id: "user_2" } };
    queryClient.setQueryData(getMyPreferencesQueryKey("user_2"), response());
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <AccountHost />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("pushRetry")).toBeNull();
    expect(screen.queryByText("pushEnableError")).toBeNull();
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  it("does not ask for push when the write leaves no push on", async () => {
    isAccountEnabled = false;
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(setAccountEnabled).not.toHaveBeenCalled();
  });

  /**
   * Consent and the cells both gate a push, and nothing else on this page
   * takes the consent back. Left standing over an empty banner column, it says
   * push is welcome on an account that sends none, until the reader signs out.
   */
  it("releases the consent when the last banner goes off", async () => {
    renderKinds(
      MATRIX.map((cell) =>
        cell.channel === "OS_BANNER"
          ? { ...cell, enabled: cell.category === "SYSTEM" }
          : cell,
      ),
    );

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(setAccountEnabled).toHaveBeenCalledWith(false);
    });
  });

  /** Every other kind that still pushes needs the consent this one held. */
  it("keeps the consent while another kind still pushes", async () => {
    renderKinds(
      MATRIX.map((cell) =>
        cell.channel === "OS_BANNER"
          ? {
              ...cell,
              enabled:
                cell.category === "SYSTEM" || cell.category === "CHAT_MENTION",
            }
          : cell,
      ),
    );

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(1);
    });
    expect(setAccountEnabled).not.toHaveBeenCalled();
  });

  it("keeps consent when another row enables push during an in-flight write", async () => {
    let resolveFirst: (value: ReturnType<typeof response>) => void;
    let resolveSecond: (value: ReturnType<typeof response>) => void;
    patchMyPreferences
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof response>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof response>>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    renderKinds(
      MATRIX.map((cell) =>
        cell.channel === "OS_BANNER"
          ? { ...cell, enabled: cell.category === "SYSTEM" }
          : cell,
      ),
    );

    await toggle("kindSystem", "channelPush");
    await toggle("kindTaskUpdate", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolveFirst!(
        response(
          MATRIX.map((cell) =>
            cell.channel === "OS_BANNER" ? { ...cell, enabled: false } : cell,
          ),
        ),
      );
    });

    expect(setAccountEnabled).not.toHaveBeenCalledWith(false);

    await act(async () => {
      resolveSecond!(response());
    });
  });

  /**
   * The stop the reader pressed has to still read as pressed once Core answers.
   * A stop that wrote cells it does not itself describe would settle back onto
   * another one, which is the reader's press being undone in front of them.
   */
  it("stays on the stop the reader picked once the write lands", async () => {
    renderKinds();

    await pickPreset("groupChat", "presetOff");

    await waitFor(() => {
      expect(presetButton("groupChat")).toHaveTextContent("presetOff");
    });
  });

  /**
   * The common write needs no consent at all, and it still paints before the
   * network answers. That is the whole point of painting: the row moves under
   * the press rather than a round trip later.
   */
  it("shows the picked channels before the write lands", async () => {
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    expect(setAccountEnabled).not.toHaveBeenCalled();
    expect(cellFor("kindSystem", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /**
   * Recording the account-wide consent writes its own preferences PATCH and
   * seeds this cache with the answer that write returned. That answer predates
   * the delivery this reader just picked, so a paint before the consent is
   * dropped again the moment the consent lands.
   */
  it("keeps the picked channel on the row after the consent lands", async () => {
    isAccountEnabled = false;
    setAccountEnabled.mockImplementation(async () => {
      queryClient.setQueryData(getMyPreferencesQueryKey("user_1"), {
        data: { ...response(MATRIX).data, pushOptIn: true },
      });
      return true;
    });
    // Still in flight, so the row shows the optimistic paint and nothing else.
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(setAccountEnabled).toHaveBeenCalledWith(true);
    });
    expect(cellFor("kindSystem", "channelPush")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  /**
   * The permission prompt waits on a person, and it can stand for as long as
   * they leave it standing. The group is busy from the press, not from the
   * answer, so a second press cannot land a write the first one then
   * overwrites on its way back.
   */
  it("marks the group busy while the permission prompt stands", async () => {
    isAccountEnabled = false;
    setAccountEnabled.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await pickPreset("groupChat", "presetMost");

    await openPresets("groupChat");
    await waitFor(() => {
      expect(presetItem("presetOff")).toHaveAttribute("aria-disabled", "true");
    });

    await userEvent.setup().click(presetItem("presetOff"));
    expect(patchMyPreferences).not.toHaveBeenCalled();
  });

  /**
   * The answer never leaves the tab order. A control the browser disables
   * drops out of it under the reader's finger, and a screen reader loses the
   * control it was on; this one opens throughout, and the write is refused at
   * the situation the press lands on.
   */
  it("keeps the answer reachable while a write is in flight", async () => {
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await pickPreset("groupChat", "presetMost");

    const answer = presetButton("groupChat");
    expect(answer).toBeEnabled();
    expect(answer).not.toHaveAttribute("aria-disabled");

    await pickPreset("groupChat", "presetOff");
    expect(patchMyPreferences).toHaveBeenCalledTimes(1);
  });

  it("puts the group back on its answer when a group write fails", async () => {
    expectConsole("error", "Failed to update the notification preference");
    const logged = vi.spyOn(console, "error");
    patchMyPreferences.mockRejectedValueOnce(new Error("nope"));
    renderKinds();

    await pickPreset("groupChat", "presetOff");

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
    expect(logged).toHaveBeenCalledWith(
      "Failed to update the notification preference",
      "Error",
    );
    logged.mockRestore();
    expect(presetButton("groupChat")).toHaveTextContent("presetEssential");
  });

  /**
   * The row speaks the moment its write stops being busy. A rollback that
   * lands later than that flag is a row that says the kind now arrives where
   * the write failed to put it, and then falls silent: the correction changes
   * the sentence to nothing, and a region that goes empty says nothing at all.
   */
  it("never speaks the channels a failed write did not store", async () => {
    expectConsole("error", "Failed to update the notification preference");
    patchMyPreferences.mockRejectedValueOnce(new Error("nope"));
    renderKinds();

    // Every sentence the region ever holds, not just the one it ends on: a
    // wrong sentence is spoken when it lands, and taking it down again does
    // not unsay it.
    const said: string[] = [];
    const row = stops("kindSystem");
    const observer = new MutationObserver(() => {
      said.push(spoken(row));
    });
    observer.observe(row, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    await toggle("kindSystem", "channelPush");

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(cellFor("kindSystem", "channelPush")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });
    observer.disconnect();

    expect(said.filter(Boolean)).not.toContain(
      "channelsAnnounce kindSystem channelInApp, channelPush",
    );
  });

  it("puts the row back when the write fails", async () => {
    expectConsole("error", "Failed to update the notification preference");
    patchMyPreferences.mockRejectedValueOnce(new Error("nope"));
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
    expect(cellFor("kindSystem", "channelInApp")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("keeps both choices when parallel writes resolve out of order", async () => {
    let resolveChat: (value: ReturnType<typeof response>) => void;
    let resolveTask: (value: ReturnType<typeof response>) => void;
    patchMyPreferences
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof response>>((resolve) => {
            resolveChat = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof response>>((resolve) => {
            resolveTask = resolve;
          }),
      );
    renderKinds();

    await toggle("kindChatMention", "channelInApp");
    await toggle("kindTaskUpdate", "channelPush");

    await waitFor(() => {
      expect(patchMyPreferences).toHaveBeenCalledTimes(2);
    });

    resolveTask!(
      response(
        MATRIX.map((cell) =>
          cell.category === "TASK_UPDATE" ? { ...cell, enabled: true } : cell,
        ),
      ),
    );
    resolveChat!(
      response(
        MATRIX.map((cell) =>
          cell.category === "CHAT_MENTION" && cell.channel === "IN_APP"
            ? { ...cell, enabled: false }
            : cell,
        ),
      ),
    );

    await waitFor(() => {
      expect(cellFor("kindChatMention", "channelInApp")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(cellFor("kindTaskUpdate", "channelPush")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });
  });

  it("draws nothing for a kind Core does not send", () => {
    renderKinds(MATRIX.filter((cell) => cell.category !== "SYSTEM"));

    expect(
      screen.queryByRole("group", { name: "deliveryAriaLabel kindSystem" }),
    ).toBeNull();
    expect(presetButton("groupTask")).toBeInTheDocument();
  });

  it("takes no second press on a channel cell while its write is in flight", async () => {
    patchMyPreferences.mockReturnValue(new Promise(() => {}));
    renderKinds();

    await toggle("kindSystem", "channelInApp");

    const cell = cellFor("kindSystem", "channelInApp");
    await waitFor(() => {
      expect(cell).toHaveAttribute("aria-disabled", "true");
    });

    await toggle("kindSystem", "channelInApp");

    expect(patchMyPreferences).toHaveBeenCalledTimes(1);
  });

  /**
   * A session still coming is not an answer, and the preferences read cannot
   * start without one. The page waits for it rather than drawing the one row
   * it can build without the matrix and taking it away again a moment later.
   */
  /**
   * The matrix rows wait on a read: drawn from nothing, they would paint every
   * kind as off and settle onto the stored answer a moment later. The
   * marketing row comes from the account rather than the read, so it is drawn
   * at once. An empty card for the length of a round trip loses a control that
   * never needed the answer.
   */
  /**
   * The session is only half of the wait. The preferences read is the other,
   * and a page that watched the session alone would draw the kinds from an
   * empty matrix: every cell off, then the stored answer a moment later.
   */
  it("waits for the preferences read as well as the session", () => {
    renderPending();

    expect(newsRow()).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: /^deliveryAriaLabel/ }),
    ).toBeNull();
  });

  /**
   * The wait is said as well as drawn. A reader who cannot see the card meets
   * a marketing switch and nothing else for the length of a round trip, and
   * the rows arriving under a heading of their own is what tells them the
   * wait is over.
   */
  it("says the rows are on their way while the read is in flight", () => {
    renderPending();

    expect(screen.getByRole("status")).toHaveTextContent("kindsLoading");
  });

  /**
   * A read that fails is the one state with no landing. The rows never
   * arrive, the heading that would name them is not drawn, and without this
   * line the card is a marketing switch and no account of what is missing.
   * Shown as well as spoken, because a sighted reader gets no other signal.
   */
  it("says so when the read fails", async () => {
    renderFailed();

    const note = await screen.findByText("kindsLoadError");

    expect(note).toHaveAttribute("role", "status");
    expect(note).not.toHaveClass("sr-only");
  });

  /**
   * A refetch that fails over rows already on screen is not a read that
   * failed. The reader is looking at the stored answer, and a line saying it
   * did not load would be talking about something they can see.
   */
  it("says nothing when a refetch fails over rows already drawn", async () => {
    getMyPreferences.mockRejectedValue(new Error("core_down"));
    renderKinds();

    await waitFor(() => {
      expect(
        queryClient.getQueryState(getMyPreferencesQueryKey("user_1")),
      ).toMatchObject({
        status: "error",
      });
    });

    expect(screen.queryByText("kindsLoadError")).toBeNull();
    expect(presetButton("groupChat")).toBeInTheDocument();
  });

  it("waits for the read before drawing the kinds, and not before the news", () => {
    sessionPending = true;

    renderKinds();

    expect(newsRow()).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { description: /^presetAriaLabel/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("group", { name: /^deliveryAriaLabel/ }),
    ).toBeNull();
  });

  /**
   * The reminder row's email is a cell of the matrix like any other. Core
   * mails a reminder when this cell says so, the same way it raises an entry
   * when the cell beside it does (SOK-916).
   */
  it("writes the reminder emails into the matrix", async () => {
    const user = userEvent.setup();
    renderKinds();

    expect(emailCell("kindFollowUp")).toHaveAttribute("aria-pressed", "true");

    await user.click(emailCell("kindFollowUp"));

    expect(written("FOLLOW_UP", "EMAIL")).toBe(false);

    await waitFor(() => {
      expect(emailCell("kindFollowUp")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });
  });

  /**
   * Every press on a row sends the whole row. A press on In app that left the
   * email cell out of the write would switch a reader's reminder emails off
   * without saying so.
   */
  it("keeps the reminder emails through a press on another cell", async () => {
    renderKinds();

    await toggle("kindFollowUp", "channelInApp");

    expect(written("FOLLOW_UP", "IN_APP")).toBe(false);
    expect(written("FOLLOW_UP", "EMAIL")).toBe(true);
  });

  /**
   * The row speaks what it now says, email included. Read after a press that
   * turns email on, so a sentence built from the columns alone fails here
   * rather than passing on the cells it does name.
   */
  it("reads the reminder row out with its email cell in it", async () => {
    const user = userEvent.setup();
    renderKinds(
      MATRIX.map((cell) =>
        cell.category === "FOLLOW_UP" && cell.channel === "EMAIL"
          ? { ...cell, enabled: false }
          : cell,
      ),
    );

    await user.click(emailCell("kindFollowUp"));

    await waitFor(() => {
      expect(spoken(stops("kindFollowUp"))).toBe(
        "channelsAnnounce kindFollowUp channelInApp, channelEmail",
      );
    });
  });

  /**
   * Marketing is the one thing here Sokosumi sends rather than reports, and it
   * arrives by email only. It answers the same question in the same columns as
   * everything else. Unused channels have no controls on this row.
   */
  it("answers for the marketing emails in the grid, by email only", async () => {
    const user = userEvent.setup();
    renderKinds();

    const row = newsRow();

    expect(within(row).getAllByRole("button")).toHaveLength(1);

    const email = within(row).getByRole("button", {
      name: "marketingEmailsTitle",
    });

    expect(email).toHaveAttribute("aria-pressed", "false");
    expect(email).toHaveClass("text-muted-foreground");
    expect(email).not.toHaveClass("text-disabled-foreground");
    // Described by the row's own visible line rather than by a copy of it.
    expect(describedBy(email)).toBe("marketingEmailsDescription");

    await user.click(email);

    expect(setMarketing).toHaveBeenCalledWith(true);
  });

  /**
   * The write behind this row raises a toast that names the setting, so the
   * row says nothing of its own. Two voices for one press would report the
   * same change twice, in two wordings.
   */
  it("leaves the marketing row to the toast behind it", async () => {
    const user = userEvent.setup();
    renderKinds();

    const row = newsRow();

    await user.click(
      within(row).getByRole("button", {
        name: "marketingEmailsTitle",
      }),
    );

    await waitFor(() => {
      expect(setMarketing).toHaveBeenCalledWith(true);
    });
    expect(within(row).queryAllByRole("status")).toHaveLength(0);
  });

  /**
   * The email cell holds its own guard, so a second press cannot land on top
   * of the first while the card is still writing. The cell stays in the tree
   * and says it is busy rather than dropping out of the tab order under the
   * reader's finger.
   */
  it("takes no press on the email cell while its write is in flight", async () => {
    const user = userEvent.setup();
    marketingSaving = true;
    renderKinds();

    const email = within(newsRow()).getByRole("button", {
      name: "marketingEmailsTitle",
    });

    expect(email).toBeEnabled();
    expect(email).toHaveAttribute("aria-disabled", "true");
    expect(email.className).toContain("opacity-50");

    await user.click(email);

    expect(setMarketing).not.toHaveBeenCalled();
  });

  /**
   * The marketing row comes from the account rather than the matrix, so a read
   * that failed takes every other row with it and leaves this one standing.
   */
  it("keeps the marketing emails reachable with no matrix at all", () => {
    renderKinds([]);

    expect(
      within(newsRow()).getByRole("button", {
        name: "marketingEmailsTitle",
      }),
    ).toBeInTheDocument();
    // The heading describes the groups. Left standing over a box holding one
    // row about marketing, it tells the reader to set groups that are not
    // there.
    expect(screen.queryByText("kindsTitle")).toBeNull();
  });

  /**
   * The half of the browser notice that says a push is landing here.
   *
   * The push column writes the account, so without this a reader who wants
   * their laptop quiet and their phone loud has nowhere to say so. It drops
   * this browser's own subscription and leaves every cell where it was.
   */
  describe("this browser", () => {
    function silenceButton() {
      return screen.getByRole("button", { name: "deviceBannerAction" });
    }

    /**
     * The label is two words, so the line above has to carry the rest. Read on
     * its own, "Turn off" answers nothing: which push, and on what. The notice
     * already says both, one line up, so the button points at it rather than
     * repeating it and running off the edge of a phone.
     */
    it("describes the press by the notice it sits in", () => {
      renderKinds();

      const described = silenceButton().getAttribute("aria-describedby");

      expect(described).not.toBeNull();
      expect(document.getElementById(described ?? "")).toHaveTextContent(
        "deviceBannerTitle",
      );
    });

    it("silences this browser without touching the account", async () => {
      const user = userEvent.setup();
      renderKinds();

      expect(screen.getByText("deviceBannerTitle")).toBeInTheDocument();

      await user.click(silenceButton());

      await waitFor(() => {
        expect(setDeviceEnabled).toHaveBeenCalledWith(false);
      });
      expect(setAccountEnabled).not.toHaveBeenCalled();
      // The cells say what the account is set to, and this press was about
      // one browser. Writing them here would silence the reader's phone too.
      expect(patchMyPreferences).not.toHaveBeenCalled();
    });

    /** No push is asked for, so a line about push answers nothing. */
    it("says nothing while no kind asks for a push", () => {
      renderKinds(
        MATRIX.map((cell) => ({
          ...cell,
          enabled: cell.channel === "IN_APP" && cell.enabled,
        })),
      );

      expect(screen.queryByText("deviceBannerTitle")).toBeNull();
    });

    /**
     * The warning is the other half of this. It says a push the reader asked
     * for will not arrive here and offers to fix that; this says one will and
     * offers to stop it. Two of them on one screen would be one browser
     * answering itself twice.
     */
    it("leaves a browser holding no subscription to the warning", () => {
      isDeviceEnabled = false;
      renderKinds();

      expect(screen.queryByText("deviceBannerTitle")).toBeNull();
      expect(
        screen.getByText("pushBannerUnsubscribedTitle"),
      ).toBeInTheDocument();
    });

    it("says nothing on a browser that cannot push", () => {
      isSupported = false;
      renderKinds();

      expect(screen.queryByText("deviceBannerTitle")).toBeNull();
      expect(
        screen.getByText("pushBannerUnsupportedTitle"),
      ).toBeInTheDocument();
    });

    /**
     * The same missing push, and the opposite thing to say about it. This
     * reader is one Add to Home Screen from a working push, so the banner that
     * tells a desktop browser it will never happen is the wrong one here.
     */
    it("sends an iPhone outside the installed app to the Home Screen", () => {
      isSupported = false;
      isInstallable = true;
      renderKinds();

      expect(
        screen.getByText("pushBannerInstallableTitle"),
      ).toBeInTheDocument();
      expect(screen.getByText("pushBannerInstallableBody")).toBeInTheDocument();
      expect(screen.queryByText("pushBannerUnsupportedTitle")).toBeNull();
    });

    /**
     * The cell under the banner answers with it. A row that still read
     * "this browser does not support push notifications" would contradict the
     * banner above it, which says the reader can have them in two taps.
     */
    it("gives the push cells the install hint too", () => {
      isSupported = false;
      isInstallable = true;
      renderKinds();

      expect(describedBy(cellFor("kindSystem", "channelPush"))).toBe(
        "channelPushHint pushInstallableHint pushOtherDevicesHint",
      );
    });

    it("says nothing on a browser that refused the permission", () => {
      isBlocked = true;
      renderKinds();

      expect(screen.queryByText("deviceBannerTitle")).toBeNull();
      expect(screen.getByText("pushBannerDeniedTitle")).toBeInTheDocument();
    });

    /**
     * The press waits where it is while a push write is in flight, the way the
     * warning's does, and stays reachable while it waits. This write hangs on
     * the browser's own permission prompt, so it is in flight for as long as a
     * person takes to answer it, and a disabled button would leave the tab
     * order under the reader's finger for that whole time.
     */
    it("holds the press while a push write is in flight", async () => {
      const user = userEvent.setup();
      isSaving = true;
      renderKinds();

      expect(silenceButton()).toBeEnabled();
      expect(silenceButton()).toHaveAttribute("aria-disabled", "true");
      expect(silenceButton()).toHaveAttribute("aria-busy", "true");
      expect(
        silenceButton().querySelector('[data-slot="button-loading-bar"]'),
      ).not.toBeNull();

      await user.click(silenceButton());

      expect(setDeviceEnabled).not.toHaveBeenCalled();
    });
  });
});
