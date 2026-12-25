import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  saveOpenDrafts,
  useMailboxDraftAutosave,
} from "./use-mailbox-draft-autosave";

const save = vi.fn();
const onLeave = vi.fn();
const NO_FILES: File[] = [];
const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const revisions = () => save.mock.calls.map(([, version]) => version.revision);
const refuse = (error: object) =>
  save.mockResolvedValueOnce({ ok: false, error: { code: "X", ...error } });

function form(
  opened?: Parameters<typeof useMailboxDraftAutosave>[0]["opened"],
) {
  const { result, rerender, unmount } = renderHook(
    ({ text, files }) =>
      useMailboxDraftAutosave({
        fields: { text },
        files,
        isPaused: false,
        save,
        onLeave,
        opened,
      }),
    { initialProps: { text: opened?.text ?? "", files: NO_FILES } },
  );
  return {
    result,
    unmount,
    type: (text: string, files = NO_FILES) => rerender({ text, files }),
  };
}

const theirs = {
  id: "d1",
  revision: 7,
  editor: { id: "u2", name: "Bob" },
  isMine: false,
};
const opened = {
  ...theirs,
  isMine: true,
  emailId: null,
  threadId: null,
  savedAt: new Date("2026-12-25T10:00:00.000Z"),
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  text: "Hi",
  truncated: false,
  formatted: false,
  files: [{ name: "offer.pdf", size: 5 }],
};

describe("useMailboxDraftAutosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    let revision = 0;
    save.mockReset();
    save.mockImplementation(async () => ({
      ok: true,
      value: { revision: ++revision },
    }));
  });
  afterEach(() => vi.useRealTimers());

  it("saves when typing pauses, each time over the last revision", async () => {
    const { result, type } = form();
    await wait(20_000);
    expect(save).not.toHaveBeenCalled();
    type("H");
    await wait(2_000);
    type("Hi");
    expect(result.current.hasUnsaved).toBe(true);
    await wait(2_900);
    expect(save).not.toHaveBeenCalled();
    await wait(100);
    expect(save).toHaveBeenCalledExactlyOnceWith(
      { text: "Hi" },
      { id: expect.any(String), revision: 0 },
    );
    expect(result.current).toMatchObject({ status: "saved", isSaved: true });
    type("Hi Ann");
    await wait(3_000);
    expect(revisions()).toEqual([0, 1]);
    expect(save.mock.calls[1][1].id).toBe(save.mock.calls[0][1].id);
  });

  it("saves every 15 seconds while typing goes on", async () => {
    const { type } = form();
    for (let second = 0; second <= 15; second++) {
      type("x".repeat(second + 1));
      await wait(1_000);
    }
    expect(save).toHaveBeenCalledOnce();
  });

  it("sends files only when they change", async () => {
    const { type } = form();
    const files = [new File(["a"], "a.txt")];
    type("Hi", files);
    await wait(3_000);
    type("Hi Ann", files);
    await wait(3_000);
    type("Hi Ann", NO_FILES);
    await wait(3_000);
    expect(save.mock.calls.map(([, version]) => version.files)).toEqual([
      files,
      undefined,
      [],
    ]);
  });

  it("leaves the files a draft was opened with, until they are removed", async () => {
    const { result, type } = form(opened);
    type("Hi Ann");
    await wait(3_000);
    expect(save.mock.calls[0][1]).toEqual({ id: "d1", revision: 7 });
    await act(async () => result.current.removeKeptFiles());
    expect(save.mock.calls[1][1]).toMatchObject({
      replaceFiles: true,
      files: [],
    });
  });

  it("removes the kept files when asked during a running save", async () => {
    const { result, type } = form(opened);
    const running = Promise.withResolvers<unknown>();
    save.mockReturnValueOnce(running.promise);
    type("Hi Ann");
    await wait(3_000);
    // The second save stays open, so only the first has ended.
    save.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => result.current.removeKeptFiles());
    expect(save).toHaveBeenCalledOnce();
    await act(async () =>
      running.resolve({ ok: true, value: { revision: 8 } }),
    );
    expect(result.current).toMatchObject({ keptFiles: [], hasUnsaved: true });
    expect(save.mock.calls[1]?.[1]).toEqual({
      id: "d1",
      revision: 8,
      replaceFiles: true,
      files: [],
    });
  });

  it("tries again by itself, and adopts a save it had no answer to", async () => {
    const { result, type } = form(opened);
    save.mockRejectedValueOnce(new Error("offline"));
    type("Hi Ann");
    await wait(3_000);
    expect(result.current.status).toBe("failed");
    refuse({
      status: 409,
      kind: "mailbox_saved_draft_changed",
      draft: { ...theirs, revision: 8, isMine: true },
    });
    await wait(15_000);
    expect(revisions()).toEqual([7, 7, 8]);
    expect(result.current).toMatchObject({
      status: "saved",
      hasUnsaved: false,
    });
  });

  it("saves nothing over someone else until the draft is taken back", async () => {
    const { result, type } = form(opened);
    refuse({
      status: 409,
      kind: "mailbox_saved_draft_changed",
      draft: theirs,
    });
    type("Mine");
    await wait(3_000);
    expect(result.current.conflict).toEqual(theirs);
    type("Mine too");
    await wait(60_000);
    expect(save).toHaveBeenCalledOnce();
    await expect(saveOpenDrafts()).resolves.toBe(false);
    await act(async () =>
      result.current.takeBack({ ...opened, revision: 9, text: "Bob's" }),
    );
    expect(save).toHaveBeenLastCalledWith(
      { text: "Mine too" },
      { id: "d1", revision: 9 },
    );
    expect(result.current.conflict).toBeNull();
  });

  it("starts a new draft when the old one is gone", async () => {
    const { result, type } = form(opened);
    refuse({ status: 404, kind: "mailbox_saved_draft_gone" });
    type("Mine");
    await wait(3_000);
    expect(result.current).toMatchObject({ status: "gone", isSaved: false });
    type("Mine too");
    await wait(3_000);
    expect(save.mock.calls[1][1]).toMatchObject({ revision: 0 });
    expect(save.mock.calls[1][1].id).not.toBe("d1");
  });

  it("saves on leaving, once, and says whether that worked", async () => {
    const first = form();
    first.type("Hi");
    first.unmount();
    await wait(0);
    expect(save).toHaveBeenCalledOnce();
    expect(onLeave).toHaveBeenLastCalledWith(true);

    const second = form();
    save.mockRejectedValueOnce(new Error("offline"));
    second.type("Hi");
    second.unmount();
    await wait(60_000);
    expect(onLeave).toHaveBeenLastCalledWith(false);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("warns about closing the page only while something is unsaved", async () => {
    const { type } = form();
    const isWarned = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(isWarned()).toBe(false);
    type("Hi");
    expect(isWarned()).toBe(true);
    await wait(0);
    expect(isWarned()).toBe(false);
  });

  it("ends a running save before a send, and stays unsettled without an answer", async () => {
    const { result, type } = form();
    const running = Promise.withResolvers<unknown>();
    save.mockReturnValueOnce(running.promise);
    type("Hi");
    await wait(3_000);
    let settled: unknown;
    void result.current.settle(NO_FILES).then((version) => {
      settled = version;
    });
    await wait(0);
    expect(settled).toBeUndefined();
    await act(async () =>
      running.resolve({ ok: true, value: { revision: 4 } }),
    );
    expect(settled).toEqual({ id: expect.any(String), revision: 4 });

    save.mockRejectedValue(new Error("offline"));
    type("Hi Ann");
    await wait(3_000);
    await act(async () => {
      await expect(result.current.settle(NO_FILES)).resolves.toBeNull();
    });
  });
});
