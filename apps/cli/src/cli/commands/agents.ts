import {
  createAgentJob,
  fetchAgentInputSchema,
  fetchAgents,
} from "../../api/services/agent-service.js";
import { createAgentX402Job } from "../../api/services/x402-job-service.js";
import {
  applyListFilters,
  type CommandContext,
  type CommandOptions,
  option,
  optionString,
  parsePositiveInteger,
  readJsonObject,
  writeJson,
  writeText,
} from "./command-helpers.js";
import { readX402JobRequest, runX402Hire } from "./x402-hire.js";

interface AgentsCommandOptions extends CommandContext {
  subcommand?: string;
  positionalId?: string;
  options?: CommandOptions;
}

function printAgentList(
  stdout: CommandContext["stdout"],
  agents: readonly {
    id: string | null;
    name: string | null;
    kind: string | null;
  }[],
): void {
  if (agents.length === 0) {
    stdout.write("No agents found.\n");
    return;
  }
  stdout.write(
    `${agents
      .map(
        (agent) =>
          `${agent.name || "Unnamed"} [${agent.id || "unknown"}]${agent.kind === "x402" ? " x402" : ""}`,
      )
      .join("\n")}\n`,
  );
}

export async function runAgentsCommand({
  client,
  stdout,
  json = false,
  signal,
  subcommand,
  positionalId,
  options,
}: AgentsCommandOptions): Promise<void> {
  const command = subcommand || "list";
  if (command === "list") {
    const { agents } = await fetchAgents(client, signal);
    const filtered = applyListFilters(agents, {
      search: option(options, "search"),
      limit: parsePositiveInteger(option(options, "limit"), "--limit"),
      fields: (agent) => [
        agent.id,
        agent.name,
        agent.description,
        agent.kind,
        ...agent.tags,
      ],
    });
    if (json) {
      writeJson(stdout, { agents: filtered });
      return;
    }
    printAgentList(stdout, filtered);
    return;
  }

  if (command === "hire") {
    const agentId = positionalId || optionString(options, "agent");
    if (!agentId) throw new Error("agent id is required for `agents hire`");
    const inputJson = option(options, "input-json");
    const inputFile = option(options, "input-file");
    if (inputJson === undefined && inputFile === undefined) {
      throw new Error(
        "--input-json or --input-file is required for `agents hire`",
      );
    }
    const inputData = await readJsonObject(inputJson, inputFile, "input");
    const { schema } = await fetchAgentInputSchema(client, agentId, signal);
    const { job } = await createAgentJob(
      client,
      agentId,
      {
        inputSchema: schema,
        inputData,
        maxCredits: parsePositiveInteger(
          option(options, "max-credits"),
          "--max-credits",
        ),
        name: optionString(options, "name"),
      },
      signal,
    );
    if (json) {
      writeJson(stdout, { job });
      return;
    }
    writeText(stdout, [
      `Created job ${job.id || "unknown"}`,
      `agent: ${job.agentId || agentId}`,
      `status: ${job.status || "unknown"}`,
    ]);
    return;
  }

  if (command === "x402-hire") {
    const agentId = positionalId;
    if (!agentId)
      throw new Error("AGENT_ID is required for `agents x402-hire`");
    for (const name of ["organization-id", "workspace-id"])
      if (option(options, name) !== undefined)
        throw new Error(
          `agents x402-hire does not accept --${name}; it charges your workspace, or a Project with --project-id`,
        );
    const projectId = optionString(options, "project-id")?.trim();
    if (option(options, "project-id") !== undefined && !projectId)
      throw new Error("--project-id needs a Project ID");
    const request = {
      ...(await readX402JobRequest(options, "`agents x402-hire`")),
      ...(projectId ? { projectId } : {}),
    };
    await runX402Hire(
      request,
      (body) => createAgentX402Job(client, agentId, body, signal),
      stdout,
      json,
    );
    return;
  }

  throw new Error(`Unknown agents subcommand: ${command}`);
}
