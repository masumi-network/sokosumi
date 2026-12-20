/** The persisted audience for fixtures that exercise an owner's turn. */
export function ownerTurnSnapshot() {
  return {
    create: {
      generatedAt: new Date(),
      schemaVersion: 1,
      hash: "fixture",
      packet: {
        trigger: { askedBy: { kind: "OWNER" } },
        memory: { version: 0 },
      },
      byteSize: 0,
      tokenEstimate: 0,
      counts: {},
      omissions: {},
    },
  };
}
