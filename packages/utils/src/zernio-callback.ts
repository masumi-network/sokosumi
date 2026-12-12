/** Also embedded in the Web popup. Core verifies the proof and reads the saved connection. */
export function isValidZernioCallback(params: URLSearchParams): boolean {
  const connection = params.get("connection");
  const profileId = params.get("profileId");
  const status = params.get("connection_status");
  const connected = params.get("connected");
  if (
    !connection?.startsWith("zernio:") ||
    connection === "zernio:" ||
    !params.get("proof") ||
    (profileId !== null && connection !== `zernio:${profileId}`) ||
    params.has("error") ||
    params.has("error_message") ||
    params.has("error_description") ||
    /fail|error|cancel|expired/i.test(params.get("status") ?? "")
  )
    return false;

  if (status === "awaiting_selection") return true;
  if (status === null && connected === null && !params.has("accountId"))
    return true;
  return (
    (status === null || status === "connected") &&
    (connected === "tiktok" || connected === "linkedin") &&
    Boolean(params.get("accountId"))
  );
}
