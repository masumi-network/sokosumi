import type { McpToolDefinition } from "../mcp/client.js";

export interface CusoProjectSummary {
  projectId: string;
  businessName: string;
  websiteUrl?: string | null;
  organizationName?: string | null;
  hiring?: boolean;
}

export interface ChatHistoryMessage {
  id: string;
  senderRole: "cuso" | "member";
  senderName: string;
  content: string;
  createdAt: string;
  source?: string | null;
}

export function formatJsonCompact(value: unknown, maxLines = 60): string {
  const text = JSON.stringify(value, null, 2);
  if (!text) return "";
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return `${lines.slice(0, maxLines).join("\n")}\n... (${lines.length - maxLines} more lines)`;
}

export function formatCusoList(
  cusos: CusoProjectSummary[],
  activeProjectId?: string,
): string {
  if (cusos.length === 0) {
    return "No CMO.XYZ brands found on this account yet.\nRun /register <website-url> [brand-name] to create a Cuso.";
  }
  const lines = cusos.map((c, idx) => {
    const marker = c.projectId === activeProjectId ? "*" : " ";
    const site = c.websiteUrl ? ` · ${c.websiteUrl}` : "";
    const status = c.hiring ? " (onboarding)" : "";
    return `${marker} ${idx + 1}. ${c.businessName}${status}${site}\n     id: ${c.projectId}`;
  });
  return `Your CMO.XYZ brands:\n${lines.join("\n")}\n\nSwitch with /use <number-or-id>`;
}

export function formatToolsList(tools: McpToolDefinition[]): string {
  if (tools.length === 0) return "No tools returned by CMO MCP server.";
  const lines = tools.map((tool) => {
    const desc = (tool.description ?? "").split("\n")[0]?.trim() ?? "";
    const short = desc.length > 92 ? `${desc.slice(0, 89)}...` : desc;
    return `  ${tool.name.padEnd(30)} ${short}`;
  });
  return `Available CMO.XYZ tools (${tools.length}):\n${lines.join("\n")}\n\nCall any tool directly: /call <tool_name> {"key":"value"}`;
}

export function formatPlans(data: unknown): string {
  if (!data || typeof data !== "object") return formatJsonCompact(data);
  const record = data as { plans?: Array<Record<string, unknown>> };
  if (!Array.isArray(record.plans) || record.plans.length === 0) {
    return formatJsonCompact(data);
  }
  const nameWidth = Math.max(
    12,
    ...record.plans.map(
      (plan) => String(plan.name ?? plan.tier ?? "Plan").length,
    ),
  );
  const lines = record.plans.map((plan) => {
    const name = String(plan.name ?? plan.tier ?? "Plan");
    const price =
      typeof plan.priceUsd === "number"
        ? `$${plan.priceUsd}`
        : typeof plan.priceAmount === "number"
          ? `$${Math.round(plan.priceAmount / 100)}`
          : "";
    const interval = plan.interval ? `/${String(plan.interval)}` : "";
    const credits =
      typeof plan.monthlyCredits === "number"
        ? ` · ${plan.monthlyCredits.toLocaleString("en-US")} credits/mo`
        : "";
    return `  ${name.padEnd(nameWidth + 2)} ${(price + interval).padEnd(13)}${credits}`;
  });
  return `CMO.XYZ Plans:\n${lines.join("\n")}`;
}

export function formatStatusSummary(section: string, data: unknown): string {
  if (!data || typeof data !== "object") return String(data ?? "");
  const obj = data as Record<string, unknown>;

  if (section === "overview") {
    const lines: string[] = [];
    if (obj.businessName) lines.push(`Brand:    ${String(obj.businessName)}`);
    if (obj.websiteUrl) lines.push(`Website:  ${String(obj.websiteUrl)}`);
    if (obj.stage) lines.push(`Stage:    ${String(obj.stage)}`);
    if (obj.subscriptionActive !== undefined) {
      lines.push(`Plan:     ${obj.subscriptionActive ? "Active" : "Inactive"}`);
    }
    if (obj.nextAction) {
      lines.push(`\nNext: ${String(obj.nextAction)}`);
    }
    if (lines.length > 0) {
      return `${lines.join("\n")}\n\n${formatJsonCompact(obj, 30)}`;
    }
  }

  return formatJsonCompact(obj, 48);
}

export function formatChatHistory(messages: ChatHistoryMessage[]): string {
  if (messages.length === 0) return "No chat history with Cuso yet.";
  return messages
    .map((msg) => {
      const who = msg.senderRole === "cuso" ? "Cuso" : msg.senderName || "You";
      const time = msg.createdAt
        ? msg.createdAt.slice(0, 16).replace("T", " ")
        : "";
      return `[${time}] ${who}:\n${msg.content.trim()}`;
    })
    .join("\n\n");
}
