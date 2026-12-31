export function isAbortOrTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  const code = (error as { code?: unknown }).code;
  if (code === "ABORT_ERR" || code === "ETIMEDOUT") return true;
  if (error.cause && error.cause !== error) {
    return isAbortOrTimeoutError(error.cause);
  }
  return false;
}
