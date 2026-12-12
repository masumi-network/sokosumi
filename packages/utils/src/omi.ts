/** The single beta user permitted to access the Omi voice capture tab and API. */
export const OMI_BETA_ALLOWED_EMAIL = "patrick@nmkr.io";

/** True only for the authorized Omi beta account (case-insensitive exact match). */
export function isOmiBetaUserEmail(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === OMI_BETA_ALLOWED_EMAIL;
}
