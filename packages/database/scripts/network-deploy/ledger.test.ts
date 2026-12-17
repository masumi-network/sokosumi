import { describe, expect, it } from "vitest";
import { digest } from "../network-rehearsal/catalog.js";
import { classifyLedger } from "./ledger.js";

const history = ["baseline", "second", "third"].map((name) => ({
  name,
  checksum: digest(name),
}));
function finished(index: number) {
  return {
    ...history[index],
    id: String(index),
    started: "01",
    finished: "02",
    rolledBack: null,
    steps: 1,
  };
}

describe("migration ledger prefix", () => {
  it("requires a finished baseline even for an empty artifact", () => {
    expect(classifyLedger([], []).state).toBe("L-EMPTY");
    expect(
      classifyLedger(
        [{ ...finished(0), finished: null, rolledBack: "03" }],
        history,
      ).state,
    ).toBe("L-EMPTY");
  });
  it("admits only a nonempty exact prefix or the complete history", () => {
    expect(classifyLedger([finished(0)], history).state).toBe("L-PENDING");
    expect(
      classifyLedger(
        history.map((_, i) => finished(i)),
        history,
      ).state,
    ).toBe("L-CURRENT");
  });
  it("refuses foreign, out-of-order, duplicate and missing migrations", () => {
    for (const rows of [
      [{ ...finished(0), name: "BASELINE" }],
      [finished(1), finished(0)],
      [finished(0), { ...finished(0), id: "another" }],
      [finished(0), finished(2)],
      [finished(0), finished(1), { ...finished(2), name: "a-newer" }],
    ])
      expect(classifyLedger(rows, history).state).toBe("L-MISMATCH");
  });
  it("reports newer migrations after the complete history as ahead", () => {
    const complete = history.map((_, i) => finished(i));
    const newer = (name: string) => ({ ...finished(2), id: name, name });
    expect(
      classifyLedger([...complete, newer("x"), newer("y")], history),
    ).toMatchObject({ state: "L-AHEAD", prefixMatches: false, applied: 5 });
    for (const rows of [
      // A name that sorts inside the history, or newer names out of order.
      [...complete, newer("second2")],
      [...complete, newer("y"), newer("x")],
      [...complete, newer("x"), { ...newer("x"), id: "again" }],
      // Newer migrations do not hide a gap in the history.
      [finished(0), finished(1), newer("x")],
    ])
      expect(classifyLedger(rows, history).state).toBe("L-MISMATCH");
    expect(
      classifyLedger([...complete, { ...newer("x"), finished: null }], history)
        .state,
    ).toBe("L-UNFINISHED");
  });
  it("compares the full checksum of a finished migration", () => {
    expect(
      classifyLedger([{ ...finished(0), checksum: digest("other") }], history)
        .state,
    ).toBe("L-MISMATCH");
  });
  it("refuses an unfinished attempt even after a matching prefix", () => {
    expect(
      classifyLedger([finished(0), { ...finished(1), finished: null }], history)
        .state,
    ).toBe("L-UNFINISHED");
  });
  it("requires a lower-case checksum", () => {
    expect(
      classifyLedger(
        [{ ...finished(0), checksum: history[0].checksum.toUpperCase() }],
        history,
      ).state,
    ).toBe("L-CORRUPT");
  });
  it.each([{ checksum: "short" }, { steps: -1 }])(
    "validates a rolled-back-only row with %o",
    (damage) => {
      expect(
        classifyLedger(
          [{ ...finished(0), finished: null, rolledBack: "03", ...damage }],
          history,
        ).state,
      ).toBe("L-CORRUPT");
    },
  );
  it("refuses contradictory or malformed rows, including rolled-back attempts", () => {
    for (const damage of [
      { finished: "02", rolledBack: "03" },
      { id: "" },
      { name: "" },
      { started: "" },
      { steps: -1 },
      { checksum: "short" },
    ]) {
      expect(
        classifyLedger([{ ...finished(0), ...damage }], history).state,
      ).toBe("L-CORRUPT");
    }
    expect(classifyLedger([finished(0), finished(0)], history).state).toBe(
      "L-CORRUPT",
    );
  });
  it("reports a changed finished prefix before an unfinished attempt", () => {
    expect(
      classifyLedger(
        [
          { ...finished(0), checksum: digest("changed") },
          { ...finished(1), finished: null },
        ],
        history,
      ),
    ).toMatchObject({
      state: "L-UNFINISHED",
      prefixMatches: false,
      applied: 1,
      unfinished: [{ name: history[1].name, checksum: history[1].checksum }],
    });
  });
});
