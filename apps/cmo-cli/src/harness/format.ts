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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clip(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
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
    const counts = asRecord(obj.counts);
    if (counts) {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(counts)) {
        if (typeof v === "number") parts.push(`${k}: ${v}`);
      }
      if (parts.length > 0) lines.push(`Counts:   ${parts.join(" · ")}`);
    }
    const pending = asArray(obj.pendingActions);
    if (pending.length > 0) {
      lines.push("", "Pending:");
      for (const item of pending.slice(0, 6)) {
        const rec = asRecord(item);
        const label =
          str(rec?.title) ||
          str(rec?.summary) ||
          str(rec?.action) ||
          (typeof item === "string" ? item : "");
        if (label) lines.push(`  • ${clip(label, 110)}`);
      }
    }
    if (obj.nextAction) {
      lines.push("", `Next: ${String(obj.nextAction)}`);
    }
    if (lines.length > 0) {
      return lines.join("\n");
    }
  }

  if (section === "brand_brain") {
    const brain = asRecord(obj.brandBrain) ?? obj;
    const lines: string[] = [];
    const name = str(brain.businessName) || str(obj.businessName);
    if (name) lines.push(`Brand:       ${name}`);
    if (str(obj.websiteUrl)) lines.push(`Website:     ${str(obj.websiteUrl)}`);
    const summary = str(brain.summary);
    if (summary) lines.push(`Summary:     ${clip(summary, 280)}`);

    const fields: ReadonlyArray<[string, string]> = [
      ["tagline", "Tagline"],
      ["positioning", "Positioning"],
      ["valueProposition", "Value Prop"],
      ["tone", "Tone"],
      ["targetAudience", "Audience"],
      ["icp", "ICP"],
    ];
    for (const [key, label] of fields) {
      const val = str(brain[key]);
      if (val) lines.push(`${(label + ":").padEnd(13)}${clip(val, 220)}`);
    }

    const voiceObj = asRecord(brain.voice);
    if (voiceObj) {
      if (str(voiceObj.tone)) {
        lines.push(`Voice:       ${clip(str(voiceObj.tone), 220)}`);
      }
      const dos = asArray(voiceObj.do).map(str).filter(Boolean);
      if (dos.length > 0) {
        lines.push("", "Voice · Do:");
        for (const item of dos.slice(0, 5))
          lines.push(`  + ${clip(item, 120)}`);
      }
      const donts = asArray(voiceObj.dont).map(str).filter(Boolean);
      if (donts.length > 0) {
        lines.push("", "Voice · Don't:");
        for (const item of donts.slice(0, 5))
          lines.push(`  - ${clip(item, 120)}`);
      }
    } else if (str(brain.voice)) {
      lines.push(`Voice:       ${clip(str(brain.voice), 220)}`);
    }

    const audience = asArray(brain.audience).map(str).filter(Boolean);
    if (audience.length > 0) {
      lines.push("", "Audience:");
      for (const item of audience.slice(0, 6)) {
        lines.push(`  • ${clip(item, 120)}`);
      }
    }

    const products = asArray(brain.products).map(str).filter(Boolean);
    if (products.length > 0) {
      lines.push("", "Products:");
      for (const item of products.slice(0, 6)) {
        lines.push(`  • ${clip(item, 120)}`);
      }
    }

    const offers = asArray(brain.offers);
    if (offers.length > 0) {
      lines.push("", "Offers:");
      for (const offer of offers.slice(0, 5)) {
        const rec = asRecord(offer);
        const offerName = str(rec?.name) || str(rec?.title) || str(offer);
        const what = str(rec?.what) || str(rec?.description);
        if (offerName) {
          lines.push(`  • ${offerName}${what ? ` — ${clip(what, 110)}` : ""}`);
        }
      }
    }

    const pillars = asArray(brain.contentPillars ?? brain.pillars);
    if (pillars.length > 0) {
      lines.push("", "Pillars:");
      for (const p of pillars.slice(0, 8)) {
        const rec = asRecord(p);
        const pName = str(rec?.name) || str(rec?.title) || str(p);
        const desc = str(rec?.description);
        if (pName) {
          lines.push(`  • ${pName}${desc ? ` — ${clip(desc, 100)}` : ""}`);
        }
      }
    }
    if (lines.length > 0) return lines.join("\n");
  }

  if (section === "billing") {
    const billing = asRecord(obj.billing);
    if (billing) {
      const lines: string[] = [];
      if (str(obj.businessName))
        lines.push(`Brand:    ${str(obj.businessName)}`);
      const active =
        obj.subscriptionActive === true
          ? "Active"
          : billing.hasTesterCredits === true
            ? "Tester credits"
            : "Inactive";
      const tier = str(billing.tier);
      const interval = str(billing.interval);
      lines.push(
        `Plan:     ${tier ? `${tier}${interval ? ` (${interval})` : ""} · ${active}` : active}`,
      );
      if (typeof billing.availableCredits === "number") {
        lines.push(
          `Credits:  ${Math.round(billing.availableCredits).toLocaleString("en-US")} available`,
        );
      }
      if (str(billing.periodEnd)) {
        lines.push(`Renews:   ${str(billing.periodEnd).slice(0, 10)}`);
      }
      if (str(obj.nextAction)) {
        lines.push("", `Next: ${str(obj.nextAction)}`);
      }
      return lines.join("\n");
    }
  }

  if (section === "strategy") {
    const strat = asRecord(obj.strategy) ?? obj;
    const lines: string[] = [];
    if (str(strat.title)) lines.push(`Strategy: ${str(strat.title)}`);
    if (str(strat.summary)) lines.push(clip(str(strat.summary), 280));
    const goals = asArray(strat.goals ?? strat.objectives);
    if (goals.length > 0) {
      lines.push("", "Goals:");
      for (const g of goals.slice(0, 8)) {
        const rec = asRecord(g);
        const text = str(rec?.title) || str(rec?.goal) || str(g);
        if (text) lines.push(`  • ${clip(text, 120)}`);
      }
    }
    const channels = asArray(strat.channels);
    if (channels.length > 0) {
      lines.push("", "Channels:");
      for (const ch of channels.slice(0, 8)) {
        const rec = asRecord(ch);
        const name = str(rec?.channel) || str(rec?.name) || str(ch);
        const cadence = str(rec?.cadence) || str(rec?.frequency);
        if (name) {
          lines.push(`  • ${name}${cadence ? ` (${cadence})` : ""}`);
        }
      }
    }
    if (lines.length > 0) return lines.join("\n");
  }

  if (section === "calendar" || section === "drafts") {
    const items = asArray(
      obj.items ?? obj.posts ?? obj.drafts ?? obj.calendar ?? obj.entries,
    );
    if (items.length === 0) {
      return section === "drafts"
        ? "No drafts awaiting review right now."
        : "No upcoming calendar entries scheduled yet.";
    }
    const lines = items.slice(0, 15).map((item) => {
      const rec = asRecord(item);
      if (!rec) return `  • ${clip(String(item), 110)}`;
      const when = (
        str(rec.scheduledFor) ||
        str(rec.scheduledAt) ||
        str(rec.publishAt) ||
        str(rec.date)
      ).slice(0, 16);
      const platform = str(rec.platform) || str(rec.channel) || "post";
      const status = str(rec.status);
      const title =
        str(rec.title) ||
        str(rec.hook) ||
        str(rec.caption) ||
        str(rec.content) ||
        "(untitled)";
      const meta = [when, platform, status].filter(Boolean).join(" · ");
      return `  • [${meta}] ${clip(title, 96)}`;
    });
    if (items.length > 15) {
      lines.push(`  ... (${items.length - 15} more)`);
    }
    return lines.join("\n");
  }

  if (section === "channels") {
    const channels = asArray(obj.channels ?? obj.accounts ?? obj.connections);
    if (channels.length === 0) {
      return "No social or ad channels connected yet.";
    }
    return channels
      .map((ch) => {
        const rec = asRecord(ch);
        if (!rec) return `  • ${String(ch)}`;
        const platform = str(rec.platform) || str(rec.provider) || "channel";
        const handle =
          str(rec.handle) || str(rec.accountName) || str(rec.name) || "";
        const status =
          rec.connected === true
            ? "connected"
            : rec.connected === false
              ? "disconnected"
              : str(rec.status);
        return `  • ${platform.padEnd(14)} ${handle}${status ? ` (${status})` : ""}`.trimEnd();
      })
      .join("\n");
  }

  return formatJsonCompact(obj, 48);
}

export function formatSeoSummary(data: unknown): string {
  const obj = asRecord(data);
  if (!obj) return formatJsonCompact(data, 48);
  const lines: string[] = [];
  if (str(obj.websiteUrl)) lines.push(`Website:  ${str(obj.websiteUrl)}`);
  const audit = asRecord(obj.audit);
  const latest = asRecord(audit?.latest);

  if (obj.score !== undefined) {
    lines.push(`Score:    ${String(obj.score)}`);
  } else if (latest) {
    const checked = typeof latest.checked === "number" ? latest.checked : null;
    const passed = typeof latest.passed === "number" ? latest.passed : null;
    const failed =
      typeof latest.failedChecks === "number" ? latest.failedChecks : null;
    const observed = str(latest.observedAt).slice(0, 10);
    const parts: string[] = [];
    if (passed !== null && checked !== null) {
      parts.push(`${passed}/${checked} passed`);
    }
    if (failed !== null) parts.push(`${failed} failed`);
    if (observed) parts.push(`audited ${observed}`);
    if (parts.length > 0) lines.push(`Audit:    ${parts.join(" · ")}`);
  }

  if (str(audit?.status)) {
    lines.push(`Schedule: ${str(audit?.status)}`);
  }
  if (typeof obj.keywordSearchesLeft === "number") {
    lines.push(`Keywords: ${obj.keywordSearchesLeft} searches left`);
  }
  if (str(obj.summary)) lines.push("", clip(str(obj.summary), 260));

  const issues = asArray(
    latest?.issues ?? obj.issues ?? obj.findings ?? obj.suggestions,
  );
  if (issues.length > 0) {
    lines.push("", `Findings (${issues.length}):`);
    for (const item of issues.slice(0, 10)) {
      const rec = asRecord(item);
      const sev = str(rec?.severity) || str(rec?.priority);
      const title =
        str(rec?.title) ||
        str(rec?.message) ||
        str(rec?.suggestion) ||
        str(item);
      const detail = str(rec?.detail);
      if (title) {
        lines.push(
          `  • ${sev ? `[${sev}] ` : ""}${clip(title, 96)}${detail ? ` — ${clip(detail, 80)}` : ""}`,
        );
      }
    }
    if (issues.length > 10) {
      lines.push(`  ... (${issues.length - 10} more)`);
    }
  }
  return lines.length > 0 ? lines.join("\n") : formatJsonCompact(obj, 48);
}

export function formatCompetitorsSummary(data: unknown): string {
  const obj = asRecord(data);
  if (!obj) return formatJsonCompact(data, 48);
  const list = asArray(obj.competitors ?? obj.items);
  if (list.length === 0) {
    return "No competitors tracked yet. Ask Cuso to research your competitors.";
  }
  const lines = list.slice(0, 12).map((item) => {
    const rec = asRecord(item);
    if (!rec) return `  • ${String(item)}`;
    const name = str(rec.name) || str(rec.domain) || "(competitor)";
    const url = str(rec.websiteUrl) || str(rec.url);
    const note = str(rec.summary) || str(rec.positioning) || str(rec.notes);
    return `  • ${name}${url ? ` (${url})` : ""}${note ? ` — ${clip(note, 90)}` : ""}`;
  });
  return `Tracked Competitors (${list.length}):\n${lines.join("\n")}`;
}

export function formatTrendsSummary(data: unknown): string {
  const obj = asRecord(data);
  if (!obj) return formatJsonCompact(data, 48);
  const list = asArray(obj.trends ?? obj.breakouts ?? obj.items);
  if (list.length === 0) {
    return "No breakout trends detected right now.";
  }
  const lines = list.slice(0, 12).map((item) => {
    const rec = asRecord(item);
    if (!rec) return `  • ${String(item)}`;
    const topic = str(rec.topic) || str(rec.title) || str(rec.keyword);
    const score =
      rec.growth !== undefined
        ? String(rec.growth)
        : rec.score !== undefined
          ? String(rec.score)
          : "";
    return `  • ${topic || clip(JSON.stringify(rec), 90)}${score ? ` (${score})` : ""}`;
  });
  return `Breakout Trends (${list.length}):\n${lines.join("\n")}`;
}

export function formatChatHistory(messages: ChatHistoryMessage[]): string {
  const visible = messages.filter((msg) => msg.content.trim().length > 0);
  if (visible.length === 0) return "No chat history with Cuso yet.";
  return visible
    .map((msg) => {
      const who = msg.senderRole === "cuso" ? "Cuso" : msg.senderName || "You";
      const time = msg.createdAt
        ? msg.createdAt.slice(0, 16).replace("T", " ")
        : "";
      return `[${time}] ${who}:\n${msg.content.trim()}`;
    })
    .join("\n\n");
}
