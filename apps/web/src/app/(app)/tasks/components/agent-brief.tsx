"use client";

import type { AgentExampleOutput } from "@sokosumi/core-client";
import { inputSchemaSchema } from "@sokosumi/masumi/schemas";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, FileText } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactElement, useState } from "react";
import {
  AGENT_BRIEF_MAX_VISIBLE_OPTIONAL,
  type AgentBriefInput,
  describeAgentInputs,
} from "@/app/tasks/utils/agent-brief";
import { AgentIcon } from "@/components/agents/agent-icon";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { getNetworkCoreClient } from "@/lib/clients/core.browser.client";
import {
  getAgentExampleOutputs,
  getAgentName,
  getAgentResolvedIcon,
  getFullAgentAuthorName,
} from "@/lib/helpers/agent";
import { networkQueryKey } from "@/lib/network/network-query-key";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/utils/duration";
import { stripInlineMarkdown } from "@/lib/utils/strip-markdown";

// The agent and its inputs rarely change while a Task is being written.
const STALE_MS = 5 * 60 * 1000;
const MAX_EXAMPLES = 6;

/**
 * The marketplace agent a new Task mentions: who it is, what it does, what to
 * tell it, and what it sends back. The Coworker still fills the agent's form;
 * this only tells the writer what to put in the brief.
 */
export function AgentBrief({
  agentId,
  onInsertInput,
}: {
  agentId: string;
  onInsertInput: (text: string) => void;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const tDuration = useTranslations("Library.Duration.Long");
  const network = useCoreNetwork();
  const [isCollapsed, setIsCollapsed] = useState(false);

  const agentQuery = useQuery({
    queryKey: networkQueryKey(network, ["agent-brief", "agent", agentId]),
    queryFn: async (context) =>
      (await getNetworkCoreClient(network, context).getAgentById(agentId)).data,
    staleTime: STALE_MS,
    retry: false,
  });
  // Core asks the agent itself, so this can be slow or fail; the brief
  // shows without it.
  const inputsQuery = useQuery({
    queryKey: networkQueryKey(network, ["agent-brief", "inputs", agentId]),
    queryFn: async (context) => {
      const response = await getNetworkCoreClient(
        network,
        context,
      ).getAgentInputSchema(agentId);
      return describeAgentInputs(inputSchemaSchema.parse(response.data));
    },
    staleTime: STALE_MS,
    retry: false,
  });

  if (agentQuery.isPending) {
    return (
      <div
        className="bg-card-background mb-4 flex items-center gap-3 rounded-lg p-4"
        aria-busy="true"
        aria-label={t("loading")}
      >
        <Skeleton className="size-10 rounded-lg" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-48" />
        </div>
      </div>
    );
  }
  if (agentQuery.isError) return null;

  const agent = agentQuery.data;
  const name = getAgentName(agent);
  const author = getFullAgentAuthorName(agent);
  const averageTime = formatDuration(
    agent.metrics.executions.averageTime,
    tDuration,
  );
  const facts = [
    author ? t("byAuthor", { author }) : null,
    agent.credits > 0 ? t("credits", { credits: agent.credits }) : t("free"),
    averageTime ? t("usually", { duration: averageTime }) : null,
  ].filter((fact) => fact !== null);
  const lead = stripInlineMarkdown(agent.summary ?? agent.description ?? "");
  const examples = getAgentExampleOutputs(agent).slice(0, MAX_EXAMPLES);
  const contentId = `agent-brief-${agentId}`;

  return (
    <section
      aria-label={t("label", { agent: name })}
      className="bg-card-background mb-4 flex flex-col gap-3 rounded-lg p-4"
    >
      <div className="flex items-center gap-3">
        <span className="border-border bg-background flex size-10 shrink-0 items-center justify-center rounded-lg border">
          <AgentIcon
            agent={{ name, icon: getAgentResolvedIcon(agent) }}
            className="size-5"
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="text-muted-foreground truncate text-xs">
            {facts.join(" · ")}
          </p>
        </div>
        <Link
          href={`/agents/${agentId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-0.5 rounded-sm text-xs"
        >
          {t("profile")}
          <ArrowUpRight className="size-3.5" aria-hidden />
          <span className="sr-only">{t("opensInNewTab")}</span>
        </Link>
        <button
          type="button"
          aria-expanded={!isCollapsed}
          aria-controls={contentId}
          aria-label={isCollapsed ? t("expand") : t("collapse")}
          onClick={() => setIsCollapsed((collapsed) => !collapsed)}
          className="text-muted-foreground hover:text-foreground -mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md"
        >
          <ChevronDown
            className={cn(
              "size-4 transition-transform",
              !isCollapsed && "rotate-180",
            )}
            aria-hidden
          />
        </button>
      </div>

      <div id={contentId} hidden={isCollapsed} className="flex flex-col gap-3">
        {lead ? (
          <p className="line-clamp-3 text-sm text-pretty">{lead}</p>
        ) : null}

        {inputsQuery.data ? (
          <AgentBriefNeeds
            required={inputsQuery.data.required}
            optional={inputsQuery.data.optional}
            onInsertInput={onInsertInput}
          />
        ) : inputsQuery.isPending ? (
          <Skeleton className="h-4 w-3/4" />
        ) : null}

        {examples.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground text-xs">
              {t("examplesTitle")}
            </p>
            <ul className="app-scrollbar -mx-1 flex gap-2.5 overflow-x-auto px-1 pb-1">
              {examples.map((example, index) => (
                <li key={`${example.url}-${index}`} className="shrink-0">
                  <AgentBriefExample
                    example={example}
                    openLabel={t("openExample", { name: example.name })}
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** What to tell the agent, as a sentence; each input name adds itself. */
function AgentBriefNeeds({
  required,
  optional,
  onInsertInput: insert,
}: {
  required: AgentBriefInput[];
  optional: AgentBriefInput[];
  onInsertInput: (text: string) => void;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const format = useFormatter();
  const [showAll, setShowAll] = useState(false);
  if (required.length === 0 && optional.length === 0) return null;

  const visibleOptional =
    showAll || optional.length <= AGENT_BRIEF_MAX_VISIBLE_OPTIONAL + 1
      ? optional
      : optional.slice(0, AGENT_BRIEF_MAX_VISIBLE_OPTIONAL);
  const hiddenCount = optional.length - visibleOptional.length;
  const tokens = (inputs: AgentBriefInput[], extra?: ReactElement) => {
    const items = inputs.map((input) => (
      <InputToken
        key={input.id}
        input={input}
        isRequired={inputs === required}
        onInsert={insert}
      />
    ));
    return format.list(extra ? [...items, extra] : items);
  };
  const more =
    hiddenCount > 0 ? (
      <button
        key="more"
        type="button"
        onClick={() => setShowAll(true)}
        className="text-foreground underline underline-offset-2 hover:no-underline"
      >
        {t("moreInputs", { count: hiddenCount })}
      </button>
    ) : undefined;

  return (
    <p className="text-muted-foreground text-sm text-pretty">
      {required.length > 0
        ? t.rich("needs", { inputs: () => tokens(required) })
        : null}
      {required.length > 0 && optional.length > 0 ? " " : null}
      {optional.length > 0
        ? t.rich(required.length > 0 ? "optional" : "onlyOptional", {
            inputs: () => tokens(visibleOptional, more),
          })
        : null}
    </p>
  );
}

/** One input name: hover explains it, click writes it into the brief. */
function InputToken({
  input,
  isRequired,
  onInsert,
}: {
  input: AgentBriefInput;
  isRequired: boolean;
  onInsert: (text: string) => void;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const format = useFormatter();
  return (
    <span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onInsert(`${input.name}: `)}
            aria-label={t("insertInput", { input: input.name })}
            className={cn(
              "decoration-muted-foreground hover:decoration-foreground text-foreground cursor-pointer underline decoration-dashed underline-offset-4",
              isRequired && "font-medium",
            )}
          >
            {input.name}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-64">
          <span className="flex flex-col gap-0.5">
            <span className="font-medium">
              {isRequired
                ? t("requiredInput", { input: input.name })
                : t("optionalInput", { input: input.name })}
            </span>
            {input.hint ? <span>{input.hint}</span> : null}
            {input.options.length > input.inlineOptions.length ? (
              <span>
                {format.list(input.options, {
                  type: input.isMultiple ? "conjunction" : "disjunction",
                })}
              </span>
            ) : null}
            <span className="opacity-70">{t("insertHint")}</span>
          </span>
        </TooltipContent>
      </Tooltip>
      {input.inlineOptions.length > 0
        ? ` (${format.list(input.inlineOptions, {
            type: input.isMultiple ? "conjunction" : "disjunction",
          })})`
        : null}
    </span>
  );
}

/** One example the agent sent back: images show themselves, files show a card. */
function AgentBriefExample({
  example,
  openLabel,
}: {
  example: AgentExampleOutput;
  openLabel: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const isImage = example.mimeType.startsWith("image/") && !imageFailed;
  return (
    <a
      href={example.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={openLabel}
      className="border-border bg-background hover:bg-accent flex w-36 flex-col overflow-hidden rounded-md border transition-colors"
    >
      <span className="bg-muted flex h-24 items-center justify-center overflow-hidden">
        {isImage ? (
          // Agent-hosted URL on any host; next/image would need each host allow-listed.
          <img
            src={example.url}
            alt=""
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="size-full object-cover"
          />
        ) : (
          <FileText className="text-muted-foreground size-6" aria-hidden />
        )}
      </span>
      <span className="text-muted-foreground truncate px-2 py-1.5 text-xs">
        {example.name}
      </span>
    </a>
  );
}
