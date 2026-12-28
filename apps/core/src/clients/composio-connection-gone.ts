/** Composio's answer when the connected account behind a call is gone. */
export const COMPOSIO_CONNECTION_GONE =
  /no active connection found|connected[ _]?account(?:[ _]?(?:not[ _]?found|expired|disabled)|\b.{0,60}?\b(?:not found|does not exist|expired|disabled|inactive|not active))/i;
