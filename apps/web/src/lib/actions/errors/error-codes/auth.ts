// biome-ignore lint/style/noEnum: Existing enum; repo-conventions.test.mjs keeps the count from growing.
export enum AuthErrorCode {
  // Better Auth's sign-up refusal for an address that has an account.
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL = "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
}
