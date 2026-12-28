# Soko Bot and Cuso reasoning effort

Core chooses a model and a reasoning tier at admission. The tier uses the existing classifier result, turn source and recent history. It adds no model call. Bot versions still own model selection.

Previously, simple and normal base-model chats both requested low OpenAI effort. Other agent calls generally relied on defaults. Cuso requested low for strategy writing, medium for strategy critique and strong post rewrites, and sometimes sent OpenAI flags to a different provider.

## Routing

| Tier   | Agent turns                                                                                                                                                                          | Separate Cuso calls                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Low    | Standalone SIMPLE direct replies such as greetings, lookups and mechanical formatting, routine event notifications, production dispatch and the call that starts the strategy writer | Bulk calendar and post drafts, routine extraction                                     |
| Medium | Standard MANAGE_WORK, everyday edits, ordinary follow-ups and daily runs                                                                                                             | Strategy memo and critique, strong post writer, routine research where configured     |
| High   | Complex or creative work, hiring or coordinating agents, linked complex threads, Brand Brain research and refresh, strategy, month review and recovery                               | Strategy writing, original video scripts, calendar and post repairs, eligible retries |

[Turn routing](../apps/core/src/lib/soko-bot/turn-model.ts) uses the winning COMPLEX label or a complex or creative score of at least 0.5. Recovery takes priority. It includes explicit retries, failed or declined handoffs, stalled production and a follow-up linked to a failed chat within 30 minutes. A strategy dispatcher runs at low effort. The strategist and critic each use medium effort within 4,000 output tokens and 55 seconds. The final strategy writer uses high effort with up to 32,000 output tokens. A tool result alone never changes effort mid-loop.

## Provider options

[Core's mapper](../apps/core/src/lib/soko-bot/reasoning-effort.ts) matches exact model IDs. Each supported provider receives the same low, medium or high tier.

| Models                                                                                                              | AI SDK option                                                 |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [OpenAI](https://ai-sdk.dev/providers/ai-sdk-providers/openai) GPT-6 Luna, 6.1 Terra, 6.2 Sol                       | `openai.reasoningEffort`                                      |
| [Anthropic](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic) Claude Sonnet 5 and Opus 5.5                   | `anthropic.thinking.type = "adaptive"` and `anthropic.effort` |
| [Google](https://ai-sdk.dev/providers/ai-sdk-providers/google) Gemini 3.6 Flash, 3.8 Flash, 4 Carbon and 4 Hydrogen | `google.thinkingConfig.thinkingLevel`                         |
| DeepSeek, Qwen, GPT-OSS, Haiku 4.5, Gemini 2.5 Flash Lite and unknown IDs                                           | Omit effort options. The provider controls reasoning.         |

The local ChatGPT plan maps the actual OpenAI stand-in. Production DeepSeek calls, including Cuso's default bulk writer, retain provider defaults. Jev, eval judges and independent SEO editors keep their own settings.

## Cache, usage and cost

Core saves the requested tier in `classification.reasoningEffort` and logs it beside `modelId` and `modelReason` in `soko_bot_turn_start`. Both runtimes reuse it across steps and parallel research. Old or invalid tiers fall back to provider defaults. Core keeps prompt prefixes, cache keys, TTLs, summaries and Gateway routing intact. Only distinct calls such as a writer retry can request a different tier.

Agent calls allow up to 32,000 combined output and reasoning tokens, or the caller's smaller limit. Separate phases retain their existing token limits and deadlines. Budget refusals stop calendar and writer retries. Core counts reported reasoning tokens within output tokens and uses Gateway cost once. Missing reasoning detail cannot establish how much the model thought.

Low effort should shorten routine calls where the provider previously chose more reasoning. Normal work moving from low to medium and high-effort creative calls can take longer and cost more. Compare latency, reasoning tokens, cache reads and Gateway cost by model, tier and workload alongside task success. Local plan results measure behavior only.
