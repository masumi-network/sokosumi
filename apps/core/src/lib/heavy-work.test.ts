import { describe, expect, it, vi } from "vitest";
import { decodeImage } from "./heavy-work";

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
});
