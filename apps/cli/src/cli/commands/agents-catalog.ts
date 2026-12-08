/** Marketplace agent commands, in help order. */
export const AGENTS_COMMAND_CATALOG = [
  { command: "agents list", usage: "" },
  {
    command: "agents input-schema",
    usage: "AGENT_ID",
    operation: "GET /agents/{id}/input-schema",
  },
  {
    command: "agents hire",
    usage:
      "AGENT_ID --input-json JSON|--input-file FILE [--max-credits N] [--name NAME]",
  },
  {
    command: "agents x402-hire",
    usage:
      "AGENT_ID --resource URL --max-credits N [--method GET|POST] [--input-json JSON|--input-file FILE] [--idempotency-key KEY] [--name NAME] [--project-id ID]",
  },
  { command: "agents get", usage: "AGENT_ID", operation: "GET /agents/{id}" },
  {
    command: "agents jobs",
    usage: "AGENT_ID [--query scope=workspace]",
    operation: "GET /agents/{id}/jobs",
  },
  {
    command: "agents reviews",
    usage: "AGENT_ID [--query limit=N]",
    operation: "GET /agents/{id}/reviews",
  },
  {
    command: "agents my-review",
    usage: "AGENT_ID",
    operation: "GET /agents/{id}/reviews/me",
  },
  {
    command: "agents rating-eligibility",
    usage: "AGENT_ID",
    operation: "GET /agents/{id}/ratings/eligibility",
  },
] as const;
