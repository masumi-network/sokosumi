# Scroll geometry warning

Investigated on Xcode 27 / macOS 27, 2026-09-15. Not fixed in the application at that time.

- `<OnScrollGeometryChange Modifier> tried to update multiple times per frame` reproduces in a standalone SwiftUI app with no chat code, when a composer inset grows from 0 to 202 points while the list is positioned. That transition is a sufficient trigger, not the whole explanation: replacing the application room's `safeAreaInset` with a zero-spacing `VStack` still warned.
- Do not suppress geometry notifications or sample only at the end of a scroll phase: both failed the content-growth regression tests.
- Observing the content frame with `onGeometryChange` did not warn in the standalone app, but application adaptations failed native tests or only changed the warning's label.
- A fix starts by isolating the composer/viewport sizing transition and must keep initial-bottom positioning, resizing, pagination and reading position. The reproduction source is in [this file's earlier version](https://github.com/masumi-network/sokosumi/blob/150772ef1d/apps/apple/docs/scroll-geometry-warning.md).
