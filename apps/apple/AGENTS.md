# Sokosumi Apple Clients Agent Guidelines

> **Purpose**: This document provides app-specific guidelines for AI agents working on the native macOS/iOS clients. For comprehensive monorepo guidelines, see the [root AGENTS.md](../../AGENTS.md). For parity work, read [`VISION.md`](./VISION.md) for the ongoing goal and [`PARITY.md`](./PARITY.md) for the authorized scope, iteration rules, current PR, and verification record. Verify the handoff against GitHub before continuing. The next parity row runs in its own session, started with `/apple-parity-next`; `node apps/apple/scripts/parity-status.mjs` answers what is open, stale and next.

## App-Specific Architecture

**Stack**: One Xcode workspace (`Sokosumi.xcworkspace`) holding `Sokosumi.xcodeproj` (product `Sokosumi`) and the five local packages as root packages, so the `Sokosumi` scheme runs the app tests and every package suite in one command. Build and test through the workspace, not the project — `-project` cannot reach the package test targets. macOS target first, shared Swift packages under `Packages/` (first: `CoreAPI`, generated via Swift OpenAPI Generator). No iOS target yet; packages must stay free of AppKit/SwiftUI so their domain behavior remains extractable for future native clients. No `package.json`. Xcode is outside turbo and Biome. Swift tooling (SwiftLint, SwiftFormat) installs via Mint with exact pins in `Mintfile`, not Homebrew directly.

**Key directories**: `Sokosumi/` (thin SwiftUI app: auth composition/browser adapter, workspace/chat composition, views), `Packages/CoreAPI/` (generated Core HTTP client), `Packages/SokosumiAuth/` (portable auth state, OAuth session and the TokenStore port), `Packages/SokosumiChat/` (portable WorkspaceSession/ConversationSidebar/RoomTimeline, avatar loading, scoped room/draft persistence, rooms/chat flows), `Packages/SokosumiRealtime/` (Ably transport adapter, domain event delivery, room subscriptions, org presence and the open room's typing channel), `Packages/SokosumiWorkspace/` (portable cross-package coordinator and integration tests), `SokosumiTests/` (app-target tests).

## Ownership rules

Read [README.md](README.md#architecture-and-navigation) for the dependency map and source navigation. Keep it synchronized with ownership and setup changes; keep live feature/PR status only in `PARITY.md`.

- Views own layout, focus, hover and transient editing state. Dispatch chat actions through the coordinator; do not add HTTP requests or token handling to views.
- `WorkspaceState` composes package lifecycles. Reusable room/thread behavior belongs in `SokosumiChat`, auth in `SokosumiAuth`, and socket transport in `SokosumiRealtime`. The coordinator lives in `SokosumiWorkspace`; inject app configuration through its client provider rather than importing the app target or putting orchestration in a transport package.
- Preserve app-owned auth/workspace objects, per-window visibility identities and per-room/thread draft identities during extraction. Do not recreate these objects in child views.
- Deferred architecture work is listed in [docs/refactor-backlog.md](docs/refactor-backlog.md); re-audit `main` before taking an item.
- Keep cancellation and generation guards with the operation they protect. Do not widen private access merely to split an extension into another file.
- Package code must never import the app target or UI frameworks. Parsing produces portable models; SwiftUI rendering consumes them.
- For structural changes, verify the affected app and package behavior. Verify the diff for changed defaults, state lifetime, async ordering, access control and generated/project configuration.

## App-Specific Conventions

- **Talk to Core only.** Bearer OAuth token, `X-Organization-Slug` for org workspaces, omitted for personal. No Prisma, no Postgres, no `@sokosumi/database` from Swift.
- **Packages stay UI-free.** No `import SwiftUI`/`AppKit` under `Packages/`; Mac chrome lives in `Sokosumi/`.
- **Style**: human-review baseline is the Kodeco Swift style guide; machine truth is `.swiftformat` + `.swiftlint.yml` (CI-enforced). See the [Swift style rule](../../.cursor/rules/swift-style.mdc) for the baseline and the deliberate deviations.
- **UI/UX parity**: current web behavior takes precedence over stale requirements; update `PARITY.md` to match and proceed without a scope question for that discrepancy. Preserve explicit native-control preferences and the authorized chat boundary. Before changing chat UI, inspect the corresponding web source and running interaction or supplied recording. Preserve action availability, loading/error states, spacing hierarchy, focus and hover behavior while using native controls. Inspect edge clipping, rounded-corner transitions, text truncation, icon alignment, and padding while scrolling and resizing, including avatars and reactions near the composer. Verify the rendered Apple result; passing builds alone do not prove visual correctness. Record any unverified interaction explicitly.
- **SwiftUI work**: load the app-scoped `swiftui-expert-skill` (`apps/apple/.agents/skills/`) when writing, reviewing, or refactoring SwiftUI. Never install it at the repo root. Hop `@Published` writes off the current view update (Gotchas).

## Working on Apple

- [Source navigation](apple-reference.md#source-navigation) and [portable domain](apple-reference.md#portable-domain--future-clients) for package boundaries.

## App-Specific Testing

- [Commands](apple-reference.md#app-specific-commands) and [tests](apple-reference.md#app-specific-testing) for builds, devices and test selection.
- [Gotchas](apple-reference.md#app-specific-gotchas) for generated sources, lint pins, linking, resources, SwiftUI state updates, signing and OAuth.
