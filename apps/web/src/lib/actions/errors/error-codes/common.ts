// biome-ignore lint/style/noEnum: Existing enum; repo-conventions.test.mjs keeps the count from growing.
export enum CommonErrorCode {
  UNAUTHENTICATED = "UNAUTHENTICATED",
  UNAUTHORIZED = "UNAUTHORIZED",
  NOT_FOUND = "NOT_FOUND",
  BAD_INPUT = "BAD_INPUT",
  INTERNAL_SERVER_ERROR = "INTERNAL_SERVER_ERROR",
}
