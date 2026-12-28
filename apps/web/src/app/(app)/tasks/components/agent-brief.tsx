"use client";

import { inputSchemaSchema } from "@sokosumi/masumi/schemas";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactElement, useState } from "react";
import {
  AGENT_BRIEF_MAX_VISIBLE_OPTIONAL,
  type AgentBriefAttachment,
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
import { BriefAvatarTile, BriefShell } from "./brief-shell";

// The agent and its inputs rarely change while a Task is being written.
const STALE_MS = 5 * 60 * 1000;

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
      return inputSchemaSchema.parse(response.data);
    },
    staleTime: STALE_MS,
    retry: false,
  });
  // Which inputs the Coworker works out itself. Core caches the answer, but
  // the first ask is slow; the brief lists every input until it arrives.
  const inferableQuery = useQuery({
    queryKey: networkQueryKey(network, ["agent-brief", "inferable", agentId]),
    queryFn: async (context) =>
      (
        await getNetworkCoreClient(network, context).getAgentInferableInputs(
          agentId,
        )
      ).data.inputIds,
    enabled: inputsQuery.isSuccess,
    staleTime: STALE_MS,
    retry: false,
  });
  const inputs = inputsQuery.data
    ? describeAgentInputs(inputsQuery.data, new Set(inferableQuery.data ?? []))
    : null;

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
  const examples = getAgentExampleOutputs(agent).map((example, index) => ({
    key: `${example.url}-${index}`,
    href: example.url,
    name: example.name,
    imageSrc: example.mimeType.startsWith("image/") ? example.url : null,
  }));

  return (
    <BriefShell
      label={t("label", { agent: name })}
      avatar={
        <BriefAvatarTile>
          <AgentIcon
            agent={{ name, icon: getAgentResolvedIcon(agent) }}
            className="size-5"
          />
        </BriefAvatarTile>
      }
      name={name}
      facts={facts}
      profileHref={`/agents/${agentId}`}
      lead={lead}
      examples={examples}
    >
      {inputs ? (
        <AgentBriefNeeds
          attachments={inputs.attachments}
          required={inputs.required}
          optional={inputs.optional}
          onInsertInput={onInsertInput}
        />
      ) : inputsQuery.isPending ? (
        <Skeleton className="h-4 w-3/4" />
      ) : null}
    </BriefShell>
  );
}

/** What to tell the agent, as a sentence; each input name adds itself. */
function AgentBriefNeeds({
  attachments,
  required,
  optional,
  onInsertInput: insert,
}: {
  attachments: AgentBriefAttachment[];
  required: AgentBriefInput[];
  optional: AgentBriefInput[];
  onInsertInput: (text: string) => void;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const format = useFormatter();
  const [showAll, setShowAll] = useState(false);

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
      {/* With nothing required, the description is the whole brief. */}
      {required.length > 0
        ? t.rich("needs", { inputs: () => tokens(required) })
        : t("describe")}
      {attachments.map((attachment) => {
        const kinds =
          attachment.kinds.length > 0
            ? format.list(
                attachment.kinds.map((kind) => t(`fileKind.${kind}`)),
                { type: "disjunction" },
              )
            : attachment.name
              ? t("fileKind.named", { name: attachment.name })
              : t("fileKind.file");
        return (
          <span key={attachment.id}>
            {" "}
            {attachment.isOptional
              ? t("attachOptional", { kinds })
              : t("attach", { kinds })}
          </span>
        );
      })}
      {optional.length > 0 ? " " : null}
      {optional.length > 0
        ? t.rich("optional", {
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
