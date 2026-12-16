/**
 * The hiring steps that send CMO recovery emails, in hiring order
 * (docs/features/cmo-recovery-emails.md): a signed up and never hired, b
 * the Brand Brain waits to be checked, c the strategy waits for approval,
 * d no plan is chosen, e no social account is connected. After hiring, f:
 * Cuso runs but the founder stopped opening CMO.
 */
export const CMO_RECOVERY_STAGES = ["a", "b", "c", "d", "e", "f"] as const;
export type CmoRecoveryStage = (typeof CMO_RECOVERY_STAGES)[number];
/** The stages Cuso writes; A has no Cuso yet, so it is fixed text. */
export type CusoRecoveryStage = Exclude<CmoRecoveryStage, "a">;
