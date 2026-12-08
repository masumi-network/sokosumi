/** Coworker runtime commands, in help order. */
export const RUNTIME_COMMAND_CATALOG = [
  { command: "runtime key-import", usage: "[options]" },
  { command: "runtime start", usage: "TASK_ID [options]" },
  { command: "runtime complete", usage: "TASK_ID [options]" },
  { command: "runtime run", usage: "TASK_ID [options]" },
  { command: "runtime receipt", usage: "TASK_ID [options]" },
  { command: "runtime me", usage: "--coworker-id ID" },
  { command: "runtime events", usage: "--coworker-id ID" },
  {
    command: "runtime report-usage",
    usage: "--coworker-id ID --input-json JSON",
  },
] as const;
