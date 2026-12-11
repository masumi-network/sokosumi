# CMO.XYZ CLI (`cmo`)

Interactive terminal agent harness and CLI for [CMO.XYZ](https://www.cmo.xyz). Talk directly with Cuso from your terminal, attach local briefs or changelogs with `@file.md`, inspect your Brand Brain / strategy / calendar / drafts / SEO / competitors / trends, or script every `cuso_*` MCP tool in headless mode.

## Quick start

```bash
# Start or resume the 5-step onboarding wizard (Research -> Brand -> Strategy -> Plan -> Launch)
pnpm --filter @cmo-xyz/cli dev init
pnpm --filter @cmo-xyz/cli dev init https://acme.com

# Check onboarding progress in scripts or CI
pnpm --filter @cmo-xyz/cli dev init --status --json

# Run in interactive terminal harness mode (Ink TUI)
pnpm --filter @cmo-xyz/cli dev

# Sign in via browser OAuth 2.1 (PKCE against https://api.sokosumi.com/mcp/cmo)
pnpm --filter @cmo-xyz/cli dev login

# Or authenticate with a cmo_agent_... bearer token
pnpm --filter @cmo-xyz/cli dev login --token cmo_agent_...

# One-shot prompt with local file context
pnpm --filter @cmo-xyz/cli dev -p "Draft 3 LinkedIn launch posts from @README.md"

# Scriptable JSON output
pnpm --filter @cmo-xyz/cli dev plans --json
pnpm --filter @cmo-xyz/cli dev status --json
pnpm --filter @cmo-xyz/cli dev tools --json
```

## Interactive commands

Inside `cmo`:

- Type any natural-language message to chat with Cuso (streams live MCP progress).
- Mention local text files with `@path/to/file.md` to attach them as context.
- Use slash commands (`/init`, `/status`, `/brand`, `/plan`, `/calendar`, `/posts`, `/channels`, `/seo`, `/competitors`, `/trends`, `/history`, `/cusos`, `/use`, `/tools`, `/call`, `/plans`, `/register`, `/context`, `/login`, `/logout`, `/clear`, `/help`, `/exit`).
