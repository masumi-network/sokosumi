/** Coworker runtime commands, in help order. */
export const RUNTIME_COMMAND_CATALOG = [
  { command: "runtime key-import", usage: "[options]" },
  { command: "runtime start", usage: "TASK_ID [options]" },
  { command: "runtime complete", usage: "TASK_ID [options]" },
  { command: "runtime run", usage: "TASK_ID [options]" },
  { command: "runtime receipt", usage: "TASK_ID [options]" },
  {
    command: "runtime x402-hire",
    usage:
      "TASK_ID --coworker-id ID --agent-id AGENT_ID --resource URL --max-credits N [options]",
  },
  { command: "runtime me", usage: "--coworker-id ID" },
  { command: "runtime events", usage: "--coworker-id ID" },
  {
    command: "runtime report-usage",
    usage: "--coworker-id ID --input-json JSON",
  },
  {
    command: "runtime serve",
    usage: "--coworker-id ID --acp COMMAND --cwd DIR [options]",
  },
] as const;
