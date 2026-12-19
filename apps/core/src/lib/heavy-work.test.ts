import { describe, expect, it, vi } from "vitest";
import { decodeImage, tryTakeHeavySlot } from "./heavy-work";

describe("decodeImage", () => {
  it("stops waiting when the caller's job ends and never runs its decode", async () => {
    let finishFirst!: () => void;
    const first = decodeImage(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    const job = new AbortController();
    const late = vi.fn(async () => "late");
    const queued = decodeImage(late, job.signal);

    job.abort(new Error("job expired"));
    await expect(queued).rejects.toThrow("job expired");

    finishFirst();
    await first;
    expect(late).not.toHaveBeenCalled();
    // The turn it left goes to the next caller.
    await expect(decodeImage(async () => "next")).resolves.toBe("next");
  });

  it("refuses at once for a job already over", async () => {
    const job = new AbortController();
    job.abort(new Error("job expired"));
    const decode = vi.fn(async () => "never");
    await expect(decodeImage(decode, job.signal)).rejects.toThrow(
      "job expired",
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it("never decodes for an ended job inside a heavy step either", async () => {
    const step = tryTakeHeavySlot()!;
    const job = new AbortController();
    job.abort(new Error("job expired"));
    const decode = vi.fn(async () => "never");
    try {
      await expect(
        step.run(() => decodeImage(decode, job.signal)),
      ).rejects.toThrow("job expired");
    } finally {
      step.release();
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it("never decodes when the job ends as its turn is handed over", async () => {
    let finishFirst!: () => void;
    const first = decodeImage(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    const job = new AbortController();
    const late = vi.fn(async () => "late");
    const queued = decodeImage(late, job.signal);
    queued.catch(() => undefined);
    await vi.waitFor(() => expect(finishFirst).toBeTypeOf("function"));
    finishFirst();
    // The first decode's release hands the turn over; the job ends right after.
    await first;
    job.abort(new Error("job expired"));
    await expect(queued).rejects.toThrow("job expired");
    expect(late).not.toHaveBeenCalled();
  });
});
