/**
 * The hiring steps that send CMO recovery emails, in hiring order
 * (docs/features/cmo-recovery-emails.md): c the strategy waits for
 * approval, d no plan is chosen, e no social account is connected. After
 * hiring, f: Cuso runs but the founder stopped opening CMO.
 */
export const CMO_RECOVERY_STAGES = ["c", "d", "e", "f"] as const;
export type CmoRecoveryStage = (typeof CMO_RECOVERY_STAGES)[number];
