import {
  getSokoBotVersion,
  isCmoMeasurementSource,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  sokoBotDraftEmailInputSchema,
  sokoBotListIntegrationToolsInputSchema,
  sokoBotReadEmailInputSchema,
  sokoBotReadsSlack,
  sokoBotReadsXDms,
  sokoBotRunIntegrationToolInputSchema,
  sokoBotSaveEmailAttachmentInputSchema,
  sokoBotSearchInboxInputSchema,
  sokoBotSendEmailDraftInputSchema,
  sokoBotUpdateEmailsInputSchema,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { PROVIDER_INBOX_PAGE_TOKEN } from "@/lib/soko-bot/persisted-value";
import { SLACK_INBOX_PROVIDER } from "@/lib/soko-bot/slack-inbox";
import { readSokoBotSource } from "@/lib/soko-bot/source-query";
import {
  ownerPrivateRoom,
  X_INBOX_PROVIDER,
  xDmToolKind,
} from "@/lib/soko-bot/x-inbox";
import { testCopySourceBotId } from "@/services/cmo-test-copy.service";
import {
  adToolkitRefusal,
  integrationToolSearchResult,
  listIntegrationTools,
  nativeToolRefusal,
  readIntegrationTool,
  runIntegrationTool,
} from "@/services/composio-integration-tools.service";
import { GithubToolRefusedError } from "@/services/soko-bot-github.service";
import { listSokoBotIntegrationsForBot } from "@/services/soko-bot-integration-list.service";
import {
  activeIntegrationsForBot,
  fetchInboxMessage,
  fetchInboxPage,
} from "@/services/soko-bot-integrations.service";
import {
  readKeptMessage,
  searchKeptMessages,
} from "@/services/soko-bot-kept-inbox.service";
import { listMcpServersForBot } from "@/services/soko-bot-mcp.service";
import { SLACK_SOURCE } from "@/services/soko-bot-slack.service";
import { readXDm, searchXDms } from "@/services/soko-bot-x-dms.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRefusedUnsentError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { ownerDirectReader } from "./acting-scope";
import { listCalendarEvents } from "./calendar";
import { type RuntimeOperations } from "./operations";

function rethrowIntegrationError(error: unknown): never {
  if (error instanceof GithubToolRefusedError)
    throw new SokoBotRefusedUnsentError(error.message, { cause: error });
  throw error;
}

/**
 * X direct messages are the owner's alone: read for them only, and sent,
 * started or deleted only when they ask for that message in their own chat.
 */
async function xDmToolRefusal(
  authorized: AuthorizedSokoBotRuntime,
  tool: string,
): Promise<string | null> {
  const kind = xDmToolKind(tool);
  if (kind === "write")
    return (await ownerAskedThisTurn(authorized))
      ? null
      : "X direct messages are sent only when the owner asks for that message in their own chat. Offer a draft reply instead.";
  if (kind === "read")
    return (await ownerPrivateTurn(authorized))
      ? null
      : "X direct messages are private to the owner and read only in their own chat.";
  return null;
}

/** The owner typed this turn's request in their private chat. */
async function ownerAskedThisTurn(
  authorized: AuthorizedSokoBotRuntime,
): Promise<boolean> {
  return (
    authorized.askedByKind === "OWNER" &&
    authorized.turn.source === "CHAT" &&
    (await ownerPrivateTurn(authorized))
  );
}

/**
 * Whether this turn may see the owner's private X direct messages: a personal
 * bot on its owner's own turn or rhythm, answering in a chat of only the owner
 * and this bot. Never a teammate, another bot, a shared bot or a room someone
 * else is in, a direct room with more people included.
 */
async function ownerPrivateTurn(
  authorized: AuthorizedSokoBotRuntime,
): Promise<boolean> {
  if (!ownerDirectReader(authorized)) return false;
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: {
      sokoBot: { select: { userId: true } },
      destinationRoomId: true,
    },
  });
  const ownerId = turn?.sokoBot.userId;
  if (!turn || !ownerId || ownerId !== authorized.turn.actingUserId)
    return false;
  return ownerPrivateRoom(turn.destinationRoomId, {
    ownerId,
    sokoBotId: authorized.turn.sokoBotId,
  });
}

/**
 * The bot's connected account for a generic toolkit. A CMO test copy has no
 * measurement account of its own: it reads its source's (ADR 0073), and only
 * with tools Composio marks read-only.
 */
async function genericIntegration(
  authorized: AuthorizedSokoBotRuntime,
  provider: string,
) {
  const { sokoBotId } = authorized.turn;
  if (
    provider === "github" &&
    !authorized.reader.sharedScope &&
    !(await ownerPrivateTurn(authorized))
  ) {
    throw new SokoBotRefusedUnsentError(
      "Personal GitHub access is limited to the owner's private chat. Use the approved audit or file check for shared findings.",
    );
  }
  const sourceBotId = isCmoMeasurementSource(provider)
    ? await testCopySourceBotId(sokoBotId)
    : null;
  const [integration] = await activeIntegrationsForBot(
    sourceBotId ?? sokoBotId,
    "generic",
    provider,
  );
  return { integration, readOnly: sourceBotId !== null };
}

/** What to do instead: the bot asked for an app nobody connected. */
function notConnected(provider: string): string {
  return `No account for ${provider} is connected, so nothing can be read or run there. Do not try it again in this turn: call list_integrations to see what is connected (mailboxes use search_inbox), and if the work needs ${provider}, tell the owner to connect it in your settings.`;
}

export async function dispatchIntegrationsTools(
  runtime: RuntimeOperations,
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<unknown> {
  switch (input.capability) {
    case "list_integrations": {
      const [result, mcpServers] = await Promise.all([
        listSokoBotIntegrationsForBot(authorized.turn.sokoBotId),
        listMcpServersForBot(authorized.turn.sokoBotId),
      ]);
      // A bot's own ad connection is unusable: ads go through the Project's
      // ad account. The owner still sees it in Settings to disconnect it.
      return [
        ...result.integrations.filter(
          (i) => i.status !== "DISCONNECTED" && !adToolkitRefusal(i.provider),
        ),
        // Where the bot looks first for "is X connected", so its MCP servers
        // are named here too (ADR 0074).
        ...mcpServers,
      ];
    }

    case "find_integrations":
      return runtime.findIntegrations(
        authorized,
        SOKO_BOT_TOOL_INPUT_SCHEMAS.find_integrations.parse(input.input).query,
      );

    case "search_inbox": {
      const parsed = sokoBotSearchInboxInputSchema.parse(input.input);
      const integrations = await activeIntegrationsForBot(
        authorized.turn.sokoBotId,
        "email",
        parsed.provider,
      );
      const limit = parsed.limit ?? 20;
      // A token belongs to one mailbox; across several, a merged page cut
      // to the limit would skip mail the token has already moved past.
      if (parsed.pageToken && integrations.length !== 1)
        throw new SokoBotRuntimeValidationError(
          "pageToken needs the provider of the page it came from",
        );
      let nextPageToken: string | null = null;
      const readsX =
        (!parsed.provider || parsed.provider === X_INBOX_PROVIDER) &&
        !parsed.pageToken &&
        sokoBotReadsXDms(getSokoBotVersion(authorized.turn.versionId).skills) &&
        (await ownerPrivateTurn(authorized));
      const readsSlack =
        (!parsed.provider || parsed.provider === SLACK_INBOX_PROVIDER) &&
        !parsed.pageToken &&
        sokoBotReadsSlack(
          getSokoBotVersion(authorized.turn.versionId).skills,
        ) &&
        (await ownerPrivateTurn(authorized));
      const result = await readSokoBotSource({
        source: "MAIL",
        filters: {
          query: parsed.query ?? "",
          since: parsed.since ?? "",
          unreadOnly: String(parsed.unreadOnly ?? false),
        },
        queries: [
          ...integrations.map((integration) => async () => {
            const page = await fetchInboxPage(integration, {
              query: parsed.query,
              since: parsed.since ? new Date(parsed.since) : undefined,
              unreadOnly: parsed.unreadOnly,
              limit,
              pageToken: parsed.pageToken,
            });
            if (integrations.length === 1) nextPageToken = page.nextPageToken;
            return page.messages;
          }),
          ...(readsX
            ? [
                () =>
                  searchXDms(authorized.turn.sokoBotId, {
                    query: parsed.query,
                    since: parsed.since ? new Date(parsed.since) : undefined,
                    limit,
                  }),
              ]
            : []),
          ...(readsSlack
            ? [
                () =>
                  searchKeptMessages(SLACK_SOURCE, authorized.turn.sokoBotId, {
                    query: parsed.query,
                    since: parsed.since ? new Date(parsed.since) : undefined,
                    limit,
                  }),
              ]
            : []),
        ],
      });
      return {
        coverage: {
          ...result.coverage,
          includedCount: Math.min(result.rows.length, limit),
          omittedCount: Math.max(0, result.rows.length - limit),
        },
        failedSources: result.failedSources,
        note: result.note,
        messages: result.rows
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
          .slice(0, limit),
        nextPageToken,
        [PROVIDER_INBOX_PAGE_TOKEN]: nextPageToken,
      };
    }

    case "read_email": {
      const parsed = sokoBotReadEmailInputSchema.parse(input.input);
      if (parsed.provider === X_INBOX_PROVIDER) {
        const message =
          sokoBotReadsXDms(
            getSokoBotVersion(authorized.turn.versionId).skills,
          ) && (await ownerPrivateTurn(authorized))
            ? await readXDm(authorized.turn.sokoBotId, parsed.messageId)
            : null;
        if (!message)
          throw new SokoBotRuntimeValidationError(
            "No X direct message with that id from the last day for the owner",
          );
        return message;
      }
      if (parsed.provider === SLACK_INBOX_PROVIDER) {
        const message =
          sokoBotReadsSlack(
            getSokoBotVersion(authorized.turn.versionId).skills,
          ) && (await ownerPrivateTurn(authorized))
            ? await readKeptMessage(
                SLACK_SOURCE,
                authorized.turn.sokoBotId,
                parsed.messageId,
              )
            : null;
        if (!message)
          throw new SokoBotRuntimeValidationError(
            "No Slack message with that id from the last day for the owner",
          );
        return message;
      }
      const [integration] = await activeIntegrationsForBot(
        authorized.turn.sokoBotId,
        "email",
        parsed.provider,
      );
      if (!integration) {
        throw new SokoBotRuntimeValidationError(
          `No connected mailbox for provider ${parsed.provider}`,
        );
      }
      return fetchInboxMessage(integration, parsed.messageId);
    }

    case "update_emails":
      return runtime.updateEmails(
        authorized,
        sokoBotUpdateEmailsInputSchema.parse(input.input),
        input.toolCallId,
      );

    case "draft_email":
      return runtime.draftEmail(
        authorized,
        sokoBotDraftEmailInputSchema.parse(input.input),
        input.toolCallId,
      );

    case "save_email_attachment":
      return runtime.saveEmailAttachment(
        authorized,
        sokoBotSaveEmailAttachmentInputSchema.parse(input.input),
        input.toolCallId,
      );

    case "send_email_draft":
      return runtime.sendEmailDraft(
        authorized,
        sokoBotSendEmailDraftInputSchema.parse(input.input),
        input.toolCallId,
      );

    case "list_integration_tools": {
      const parsed = sokoBotListIntegrationToolsInputSchema.parse(input.input);
      const refusal = adToolkitRefusal(parsed.provider);
      if (refusal) throw new SokoBotRuntimeValidationError(refusal);
      const { integration } = await genericIntegration(
        authorized,
        parsed.provider.toLowerCase(),
      );
      if (!integration) {
        throw new SokoBotRuntimeValidationError(notConnected(parsed.provider));
      }
      return integrationToolSearchResult(
        await listIntegrationTools(integration, {
          query: parsed.query,
          limit: parsed.limit ?? 20,
        }).catch(rethrowIntegrationError),
        parsed.query,
        integration.provider.id,
      );
    }

    case "read_integration_tool":

    case "run_integration_tool": {
      const parsed = sokoBotRunIntegrationToolInputSchema.parse(input.input);
      // Nothing was sent: a refused-unsent receipt, so a retry stays allowed.
      const refusal = adToolkitRefusal(parsed.provider, parsed.tool);
      if (refusal) throw new SokoBotRefusedUnsentError(refusal);
      const xDmRefusal = await xDmToolRefusal(authorized, parsed.tool);
      if (xDmRefusal) throw new SokoBotRefusedUnsentError(xDmRefusal);
      const native = nativeToolRefusal(parsed.tool);
      if (native) throw new SokoBotRefusedUnsentError(native);
      const { integration, readOnly } = await genericIntegration(
        authorized,
        parsed.provider.toLowerCase(),
      );
      if (!integration) {
        throw new SokoBotRuntimeValidationError(notConnected(parsed.provider));
      }
      const execute =
        input.capability === "read_integration_tool" || readOnly
          ? readIntegrationTool
          : runIntegrationTool;
      return execute(integration, parsed.tool, parsed.arguments ?? {}).catch(
        rethrowIntegrationError,
      );
    }

    case "list_calendar_events":
      return listCalendarEvents(authorized, input.input);
  }
}
