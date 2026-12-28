import { describe, expect, it } from "vitest";
import {
  CMO_RECOVERY_LAUNCH_AT,
  type CmoRecoveryState,
  type CmoSignupRecoveryInput,
  cmoRecoveryAskKey,
  cmoRecoveryEmailDue,
  cmoRecoveryStepStart,
  cmoSignupRecoveryState,
  parseCmoRecoveryAskKey,
} from "./recovery";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 2027-01-19 10:00 in Berlin (UTC+1): inside the 09:00 to 18:00 window. */
const START = new Date("2027-01-19T09:00:00Z");

function state(overrides: Partial<CmoRecoveryState> = {}): CmoRecoveryState {
  return {
    sokoBotId: "bot-1",
    stage: "d",
    stepStartedAt: START,
    stepStartId: "approved-1",
    timeZone: "Europe/Berlin",
    exclusion: null,
    ...overrides,
  };
}

function sent(
  stage: CmoRecoveryState["stage"] & string,
  number: number,
  at: Date,
  stepStartId = "approved-1",
) {
  return {
    askKey: cmoRecoveryAskKey(stage, number, stepStartId),
    createdAt: at,
  };
}

const at = (ms: number) => new Date(START.getTime() + ms);

describe("cmoRecoveryEmailDue: timing per stage", () => {
  it.each([
    ["b", [1 * DAY, 3 * DAY]],
    ["c", [1 * HOUR, 2 * DAY]],
    ["d", [2 * HOUR, 1 * DAY, 3 * DAY]],
    ["e", [1 * DAY, 3 * DAY, 7 * DAY]],
  ] as const)(
    "stage %s is due at each of its times, in order, and not before",
    (stage, delays) => {
      const history: ReturnType<typeof sent>[] = [];
      delays.forEach((delay, index) => {
        const number = index + 1;
        // A minute early: nothing, even with every earlier email sent.
        expect(
          cmoRecoveryEmailDue([state({ stage })], history, at(delay - 60_000)),
        ).toBeNull();
        expect(
          cmoRecoveryEmailDue([state({ stage })], history, at(delay)),
        ).toEqual({
          sokoBotId: "bot-1",
          stage,
          number,
          askKey: `recovery:${stage}:${number}:approved-1`,
        });
        history.push(sent(stage, number, at(delay)));
      });
      // After the last one, nothing more, however long the step waits.
      expect(
        cmoRecoveryEmailDue([state({ stage })], history, at(30 * DAY)),
      ).toBeNull();
    },
  );

  it("waits for the next email's own time after the last one sent", () => {
    const history = [sent("d", 1, at(2 * HOUR))];
    expect(cmoRecoveryEmailDue([state()], history, at(23 * HOUR))).toBeNull();
    expect(cmoRecoveryEmailDue([state()], history, at(1 * DAY))).toMatchObject({
      number: 2,
    });
  });

  it("sends only the latest email when the step waited past several", () => {
    // Stuck for a week with nothing sent (say, moved onto cmo-v40 late).
    expect(cmoRecoveryEmailDue([state()], [], at(7 * DAY))).toMatchObject({
      number: 3,
      askKey: "recovery:d:3:approved-1",
    });
    // With the 1st sent, three days on skips the 2nd for the 3rd.
    expect(
      cmoRecoveryEmailDue([state()], [sent("d", 1, at(2 * HOUR))], at(3 * DAY)),
    ).toMatchObject({ number: 3 });
  });

  it("does not send an ask whose row is already written", () => {
    const history = [sent("d", 1, at(2 * HOUR))];
    expect(
      cmoRecoveryEmailDue([state()], history, at(2 * HOUR + 10 * 60_000)),
    ).toBeNull();
  });
});

describe("cmoRecoveryEmailDue: the step moving", () => {
  it("is due nothing for a step with no recovery email", () => {
    expect(
      cmoRecoveryEmailDue([state({ stage: null })], [], at(3 * DAY)),
    ).toBeNull();
  });

  it("cancels the rest when the step moves between two emails", () => {
    const history = [sent("d", 1, at(2 * HOUR))];
    // Paid after the 1st: the Cuso is now at accounts, started at payment.
    const paid = state({
      stage: "e",
      stepStartId: "subscription-1",
      stepStartedAt: at(5 * HOUR),
    });
    expect(cmoRecoveryEmailDue([paid], history, at(1 * DAY))).toBeNull();
    expect(
      cmoRecoveryEmailDue([paid], history, at(5 * HOUR + 1 * DAY)),
    ).toMatchObject({ stage: "e", number: 1 });
  });

  it("asks again from the 1st when the Cuso goes back a step and stops again", () => {
    const history = [
      sent("c", 1, at(1 * HOUR), "version-1"),
      sent("c", 2, at(2 * DAY), "version-1"),
    ];
    const newVersion = state({
      stage: "c",
      stepStartId: "version-2",
      stepStartedAt: at(3 * DAY),
    });
    expect(
      cmoRecoveryEmailDue([newVersion], history, at(3 * DAY + 1 * HOUR)),
    ).toMatchObject({ number: 1, askKey: "recovery:c:1:version-2" });
  });
});

describe("cmoRecoveryEmailDue: one a person a day", () => {
  it("sends nothing on a day the person already got a recovery email", () => {
    // D's 2nd is due at 24 hours, but C's 1st went out that same local day.
    const history = [
      sent("d", 1, at(2 * HOUR)),
      sent("c", 1, at(1 * DAY - 30 * 60_000), "version-9"),
    ];
    expect(cmoRecoveryEmailDue([state()], history, at(1 * DAY))).toBeNull();
    // The next local morning it goes.
    expect(
      cmoRecoveryEmailDue([state()], history, new Date("2027-01-21T08:00:00Z")),
    ).toMatchObject({ number: 2 });
  });

  it("picks the earliest step when two Cusos are due", () => {
    const checkout = state({ sokoBotId: "bot-d", stage: "d" });
    const strategy = state({
      sokoBotId: "bot-c",
      stage: "c",
      stepStartId: "version-1",
    });
    const accounts = state({
      sokoBotId: "bot-e",
      stage: "e",
      stepStartId: "subscription-1",
      stepStartedAt: at(-2 * DAY),
    });
    expect(
      cmoRecoveryEmailDue([accounts, checkout, strategy], [], at(3 * HOUR)),
    ).toMatchObject({ sokoBotId: "bot-c", stage: "c" });
  });

  it("picks the Brand Brain over a strategy when two Cusos are due", () => {
    const strategy = state({
      sokoBotId: "bot-c",
      stage: "c",
      stepStartId: "version-1",
      stepStartedAt: at(-3 * DAY),
    });
    const brandBrain = state({
      sokoBotId: "bot-b",
      stage: "b",
      stepStartId: "brain-1",
      stepStartedAt: at(-1 * DAY),
    });
    expect(
      cmoRecoveryEmailDue([strategy, brandBrain], [], at(1 * HOUR)),
    ).toMatchObject({ sokoBotId: "bot-b", stage: "b", number: 1 });
  });

  it("picks the step that started first when two Cusos wait at the same step", () => {
    const later = state({ sokoBotId: "bot-late", stepStartId: "a-2" });
    const earlier = state({
      sokoBotId: "bot-early",
      stepStartId: "a-1",
      stepStartedAt: at(-1 * HOUR),
    });
    expect(
      cmoRecoveryEmailDue([later, earlier], [], at(3 * HOUR)),
    ).toMatchObject({ sokoBotId: "bot-early" });
  });
});

describe("cmoRecoveryEmailDue: daytime in the Cuso's time zone", () => {
  it("holds an email due at night until 09:00", () => {
    // Step started 00:00 Berlin; D's 1st is due at 02:00 local.
    const night = state({ stepStartedAt: new Date("2027-01-18T23:00:00Z") });
    expect(
      cmoRecoveryEmailDue([night], [], new Date("2027-01-19T01:00:00Z")),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([night], [], new Date("2027-01-19T07:59:00Z")),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([night], [], new Date("2027-01-19T08:00:00Z")),
    ).toMatchObject({ number: 1 });
  });

  it("sends nothing from 18:00", () => {
    expect(
      cmoRecoveryEmailDue([state()], [], new Date("2027-01-19T17:00:00Z")),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([state()], [], new Date("2027-01-19T16:59:00Z")),
    ).toMatchObject({ number: 1 });
  });

  it("reads the hour in the Cuso's own time zone", () => {
    // 16:00 UTC is 08:00 in Los Angeles.
    const west = state({ timeZone: "America/Los_Angeles" });
    expect(
      cmoRecoveryEmailDue([west], [], new Date("2027-01-19T16:00:00Z")),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([west], [], new Date("2027-01-19T17:00:00Z")),
    ).toMatchObject({ number: 1 });
  });

  it("reads an unknown time zone as UTC", () => {
    const broken = state({ timeZone: "Mars/Olympus" });
    expect(
      cmoRecoveryEmailDue([broken], [], new Date("2027-01-19T12:00:00Z")),
    ).toMatchObject({ number: 1 });
    expect(
      cmoRecoveryEmailDue([broken], [], new Date("2027-01-19T19:00:00Z")),
    ).toBeNull();
  });
});

describe("cmoRecoveryEmailDue: never", () => {
  it.each([
    "test_copy",
    "archived",
    "paused_for_payment",
    "unverified_email",
    "turned_off",
  ] as const)("sends nothing for %s", (exclusion) => {
    expect(
      cmoRecoveryEmailDue([state({ exclusion })], [], at(3 * HOUR)),
    ).toBeNull();
  });

  it("still sends for another Cuso of the person that is not excluded", () => {
    const testCopy = state({ sokoBotId: "bot-test", exclusion: "test_copy" });
    const real = state({ sokoBotId: "bot-real", stepStartId: "approved-2" });
    expect(
      cmoRecoveryEmailDue([testCopy, real], [], at(3 * HOUR)),
    ).toMatchObject({ sokoBotId: "bot-real" });
  });
});

describe("cmoRecoveryEmailDue: F, a running Cuso the founder stopped opening", () => {
  /** Hired and running; the founder last opened CMO at START (token visit-1). */
  const idle = (overrides: Partial<CmoRecoveryState> = {}) =>
    state({
      stage: "f",
      stepStartId: "visit-1",
      postsOut: 9,
      ...overrides,
    });

  it("is due nothing before 14 days without a visit", () => {
    expect(cmoRecoveryEmailDue([idle()], [], at(14 * DAY - 60_000))).toBeNull();
  });

  it("sends the 1st at day 14 and the 2nd at day 28", () => {
    expect(cmoRecoveryEmailDue([idle()], [], at(14 * DAY))).toEqual({
      sokoBotId: "bot-1",
      stage: "f",
      number: 1,
      askKey: "recovery:f:1:visit-1",
    });
    const history = [sent("f", 1, at(14 * DAY), "visit-1")];
    expect(cmoRecoveryEmailDue([idle()], history, at(20 * DAY))).toBeNull();
    expect(cmoRecoveryEmailDue([idle()], history, at(28 * DAY))).toMatchObject({
      number: 2,
      askKey: "recovery:f:2:visit-1",
    });
  });

  it("stops after day 28", () => {
    const history = [
      sent("f", 1, at(14 * DAY), "visit-1"),
      sent("f", 2, at(28 * DAY), "visit-1"),
    ];
    expect(cmoRecoveryEmailDue([idle()], history, at(60 * DAY))).toBeNull();
  });

  it("still sends the 2nd at day 28 after a 1st that went out late", () => {
    // No posts went out from day 14 to 20, so the 1st waited until day 20.
    const history = [sent("f", 1, at(20 * DAY), "visit-1")];
    expect(cmoRecoveryEmailDue([idle()], history, at(28 * DAY))).toMatchObject({
      number: 2,
    });
  });

  it.each([0, undefined])(
    "is due nothing while no posts go out (%s in 14 days)",
    (postsOut) => {
      expect(
        cmoRecoveryEmailDue([idle({ postsOut })], [], at(14 * DAY)),
      ).toBeNull();
    },
  );

  it("starts again from the 1st after a visit", () => {
    const history = [sent("f", 1, at(14 * DAY), "visit-1")];
    const back = idle({ stepStartId: "visit-2", stepStartedAt: at(15 * DAY) });
    expect(cmoRecoveryEmailDue([back], history, at(28 * DAY))).toBeNull();
    expect(cmoRecoveryEmailDue([back], history, at(29 * DAY))).toMatchObject({
      number: 1,
      askKey: "recovery:f:1:visit-2",
    });
  });

  it("counts using Cuso through a CMO MCP client as a visit", () => {
    // Worked with Cuso from Claude on day 10: nothing until day 24.
    const mcp = idle({ lastMcpUse: { id: "mcp-1", at: at(10 * DAY) } });
    expect(cmoRecoveryEmailDue([mcp], [], at(14 * DAY))).toBeNull();
    expect(cmoRecoveryEmailDue([mcp], [], at(24 * DAY))).toMatchObject({
      number: 1,
      askKey: "recovery:f:1:mcp-1",
    });
    // An MCP use older than the last CMO visit changes nothing.
    const older = idle({ lastMcpUse: { id: "mcp-0", at: at(-3 * DAY) } });
    expect(cmoRecoveryEmailDue([older], [], at(14 * DAY))).toMatchObject({
      askKey: "recovery:f:1:visit-1",
    });
    expect(cmoRecoveryStepStart(mcp)).toEqual({
      stepStartedAt: at(10 * DAY),
      stepStartId: "mcp-1",
    });
  });

  it("reads MCP use for F only", () => {
    const checkout = state({ lastMcpUse: { id: "mcp-1", at: at(1 * HOUR) } });
    expect(cmoRecoveryEmailDue([checkout], [], at(2 * HOUR))).toMatchObject({
      stage: "d",
      askKey: "recovery:d:1:approved-1",
    });
  });

  it("gives way to a Cuso stuck at an earlier step on the same day", () => {
    const hiring = state({ sokoBotId: "bot-2", stepStartId: "approved-2" });
    expect(
      cmoRecoveryEmailDue([idle(), hiring], [], at(14 * DAY)),
    ).toMatchObject({ sokoBotId: "bot-2", stage: "d" });
  });

  it("holds an F email due at night until 09:00", () => {
    // Day 14 at 02:00 in Berlin: nothing until 09:00.
    const night = new Date(START.getTime() + 14 * DAY - 8 * HOUR);
    const idleAtNight = idle({ stepStartedAt: at(-8 * HOUR) });
    expect(cmoRecoveryEmailDue([idleAtNight], [], night)).toBeNull();
    expect(
      cmoRecoveryEmailDue([idleAtNight], [], at(14 * DAY - 1 * HOUR)),
    ).toMatchObject({ stage: "f", number: 1 });
  });

  it.each([
    "test_copy",
    "archived",
    "paused_for_payment",
    "unverified_email",
    "turned_off",
  ] as const)("sends no F for %s", (exclusion) => {
    expect(
      cmoRecoveryEmailDue([idle({ exclusion })], [], at(14 * DAY)),
    ).toBeNull();
  });
});

describe("recovery ask keys", () => {
  it("round-trips a key", () => {
    expect(parseCmoRecoveryAskKey(cmoRecoveryAskKey("e", 3, "sub-1"))).toEqual({
      stage: "e",
      number: 3,
      stepStartId: "sub-1",
    });
  });

  it.each([
    "strategy:abc",
    "recovery:x:1:abc",
    "recovery:d:0:abc",
    "recovery:d:one:abc",
    "recovery:d:1:",
  ])("reads %s as no recovery key", (key) => {
    expect(parseCmoRecoveryAskKey(key)).toBeNull();
  });
});

describe("cmoRecoveryEmailDue: launch", () => {
  it("never emails about a step that started before launch, however long it waits", () => {
    const before = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - 60_000);
    // Ten days on, at 11:00 in Berlin.
    const later = new Date(
      CMO_RECOVERY_LAUNCH_AT.getTime() + 10 * DAY + 10 * HOUR,
    );
    expect(
      cmoRecoveryEmailDue([state({ stepStartedAt: before })], [], later),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue(
        [state({ stepStartedAt: CMO_RECOVERY_LAUNCH_AT })],
        [],
        later,
      ),
    ).toMatchObject({ stage: "d" });
  });

  /** Launch plus `ms`; plus 10 hours is 11:00 in Berlin. */
  const fromLaunch = (ms: number) =>
    new Date(CMO_RECOVERY_LAUNCH_AT.getTime() + ms);
  const idleSinceBefore = state({
    stage: "f",
    stepStartId: "visit-1",
    postsOut: 9,
    stepStartedAt: fromLaunch(-60 * DAY),
  });

  it("counts F for a founder idle since before launch from launch, so the 1st comes 14 days after it", () => {
    expect(
      cmoRecoveryEmailDue([idleSinceBefore], [], fromLaunch(10 * HOUR)),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue(
        [idleSinceBefore],
        [],
        fromLaunch(13 * DAY + 10 * HOUR),
      ),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue(
        [idleSinceBefore],
        [],
        fromLaunch(14 * DAY + 10 * HOUR),
      ),
    ).toMatchObject({
      stage: "f",
      number: 1,
      askKey: "recovery:f:1:visit-1@launch",
    });
    const history = [
      sent("f", 1, fromLaunch(14 * DAY + 10 * HOUR), "visit-1@launch"),
    ];
    expect(
      cmoRecoveryEmailDue(
        [idleSinceBefore],
        history,
        fromLaunch(28 * DAY + 10 * HOUR),
      ),
    ).toMatchObject({ number: 2, askKey: "recovery:f:2:visit-1@launch" });
  });

  it("counts F from a visit or MCP use after launch, and from launch for an MCP use before it", () => {
    expect(
      cmoRecoveryStepStart({
        ...idleSinceBefore,
        lastMcpUse: { id: "mcp-1", at: fromLaunch(-DAY) },
      }),
    ).toEqual({
      stepStartedAt: CMO_RECOVERY_LAUNCH_AT,
      stepStartId: "mcp-1@launch",
    });
    expect(
      cmoRecoveryStepStart({
        ...idleSinceBefore,
        lastMcpUse: { id: "mcp-1", at: fromLaunch(3 * DAY) },
      }),
    ).toEqual({ stepStartedAt: fromLaunch(3 * DAY), stepStartId: "mcp-1" });
    const visited = { ...idleSinceBefore, stepStartedAt: fromLaunch(5 * DAY) };
    expect(
      cmoRecoveryEmailDue([visited], [], fromLaunch(14 * DAY + 10 * HOUR)),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([visited], [], fromLaunch(19 * DAY + 10 * HOUR)),
    ).toMatchObject({ askKey: "recovery:f:1:visit-1" });
  });

  it("leaves steps other than F before launch as they started", () => {
    expect(
      cmoRecoveryStepStart({
        ...idleSinceBefore,
        stage: "e",
        lastMcpUse: { id: "mcp-1", at: fromLaunch(3 * DAY) },
      }),
    ).toEqual({ stepStartedAt: fromLaunch(-60 * DAY), stepStartId: "visit-1" });
  });

  it("never sends B for a Brand Brain last saved before launch", () => {
    const saved = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - 60_000);
    const brain = state({ stage: "b", stepStartedAt: saved });
    // Thirty days on, at 11:00 in Berlin: B's 2nd would be due.
    const later = new Date(
      CMO_RECOVERY_LAUNCH_AT.getTime() + 30 * DAY + 10 * HOUR,
    );
    expect(cmoRecoveryEmailDue([brain], [], later)).toBeNull();
  });
});

describe("cmoRecoveryEmailDue: stage B, the Brand Brain waits", () => {
  const brain = (overrides: Partial<CmoRecoveryState> = {}) =>
    state({ stage: "b", stepStartId: "brain-1", ...overrides });

  it("cancels the 2nd when the Brand Brain is confirmed after the 1st", () => {
    const history = [sent("b", 1, at(1 * DAY), "brain-1")];
    // Confirmed: the Cuso now waits at the strategy, which is not written yet.
    expect(
      cmoRecoveryEmailDue([brain({ stage: null })], history, at(3 * DAY)),
    ).toBeNull();
  });

  it("keeps the count when Cuso saves the essentials again", () => {
    // The 1st went out; a later save moves the clock but not the key.
    const history = [sent("b", 1, at(1 * DAY), "brain-1")];
    const saved = brain({ stepStartedAt: at(2 * DAY) });
    expect(cmoRecoveryEmailDue([saved], history, at(4 * DAY))).toBeNull();
    expect(cmoRecoveryEmailDue([saved], history, at(5 * DAY))).toMatchObject({
      number: 2,
      askKey: "recovery:b:2:brain-1",
    });
  });
});

/** A person who signed up through CMO at 10:00 UTC. */
function signup(
  overrides: Partial<CmoSignupRecoveryInput> = {},
): CmoSignupRecoveryInput {
  return {
    signUpId: "signup-1",
    signedUpAt: new Date("2027-01-15T10:00:00Z"),
    mayHire: true,
    hiredCuso: false,
    worksWithCuso: false,
    emailVerified: true,
    recoveryEmailsOn: true,
    ...overrides,
  };
}

const afterSignup = (ms: number) =>
  new Date(new Date("2027-01-15T10:00:00Z").getTime() + ms);

describe("cmoSignupRecoveryState: who gets stage A", () => {
  it("reads a CMO signup who may hire and never hired as stage A, in UTC", () => {
    expect(cmoSignupRecoveryState(signup())).toEqual({
      sokoBotId: null,
      stage: "a",
      stepStartedAt: new Date("2027-01-15T10:00:00Z"),
      stepStartId: "signup-1",
      timeZone: "UTC",
      exclusion: null,
    });
  });

  it.each([
    ["may not hire (invite only)", { mayHire: false }],
    ["hired a Cuso, archived or live", { hiredCuso: true }],
    ["works with someone else's Cuso", { worksWithCuso: true }],
  ] as const)("is no stage A when %s", (_why, overrides) => {
    expect(cmoSignupRecoveryState(signup(overrides)).stage).toBeNull();
  });

  it.each([
    ["unverified_email", { emailVerified: false }],
    ["turned_off", { recoveryEmailsOn: false }],
  ] as const)("excludes %s", (exclusion, overrides) => {
    expect(cmoSignupRecoveryState(signup(overrides)).exclusion).toBe(exclusion);
  });
});

describe("cmoRecoveryEmailDue: stage A, signed up and never hired", () => {
  it("is due 2 hours, then 3 days, after the signup", () => {
    const states = [cmoSignupRecoveryState(signup())];
    expect(
      cmoRecoveryEmailDue(states, [], afterSignup(2 * HOUR - 60_000)),
    ).toBeNull();
    expect(cmoRecoveryEmailDue(states, [], afterSignup(2 * HOUR))).toEqual({
      sokoBotId: null,
      stage: "a",
      number: 1,
      askKey: "recovery:a:1:signup-1",
    });
    const history = [sent("a", 1, afterSignup(2 * HOUR), "signup-1")];
    expect(
      cmoRecoveryEmailDue(states, history, afterSignup(3 * DAY - 60_000)),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue(states, history, afterSignup(3 * DAY)),
    ).toMatchObject({ number: 2, askKey: "recovery:a:2:signup-1" });
    history.push(sent("a", 2, afterSignup(3 * DAY), "signup-1"));
    expect(
      cmoRecoveryEmailDue(states, history, afterSignup(30 * DAY)),
    ).toBeNull();
  });

  it("never sends A to a person who signed up before launch", () => {
    const early = cmoSignupRecoveryState(
      signup({
        signedUpAt: new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - 60_000),
      }),
    );
    // Two hours after launch, at 10:00 UTC: A's 1st would be due.
    const now = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() + 10 * HOUR);
    expect(cmoRecoveryEmailDue([early], [], now)).toBeNull();
  });

  it("holds a signup at night until 09:00 UTC", () => {
    const late = cmoSignupRecoveryState(
      signup({ signedUpAt: new Date("2027-01-15T23:00:00Z") }),
    );
    expect(
      cmoRecoveryEmailDue([late], [], new Date("2027-01-16T01:00:00Z")),
    ).toBeNull();
    expect(
      cmoRecoveryEmailDue([late], [], new Date("2027-01-16T09:00:00Z")),
    ).toMatchObject({ stage: "a", number: 1 });
  });

  it("sends nothing once the person hired", () => {
    const history = [sent("a", 1, afterSignup(2 * HOUR), "signup-1")];
    const hired = cmoSignupRecoveryState(signup({ hiredCuso: true }));
    expect(cmoRecoveryEmailDue([hired], history, afterSignup(3 * DAY))).toBe(
      null,
    );
  });

  it.each([{ emailVerified: false }, { recoveryEmailsOn: false }])(
    "sends nothing when %o",
    (overrides) => {
      expect(
        cmoRecoveryEmailDue(
          [cmoSignupRecoveryState(signup(overrides))],
          [],
          afterSignup(2 * HOUR),
        ),
      ).toBeNull();
    },
  );
});
