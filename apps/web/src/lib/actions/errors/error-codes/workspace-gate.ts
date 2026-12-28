// biome-ignore lint/style/noEnum: Existing enum; repo-conventions.test.mjs keeps the count from growing.
export enum WorkspaceGateErrorCode {
  PERSONAL_WORKSPACE_ALREADY_EXISTS = "PERSONAL_WORKSPACE_ALREADY_EXISTS",
  LAST_WORKSPACE = "LAST_WORKSPACE",
  WORKSPACE_HAS_DEPENDENTS = "WORKSPACE_HAS_DEPENDENTS",
}
