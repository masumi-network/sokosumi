# Testing standards

- Use fake timers or an injected clock in unit tests. Mock network calls, dynamically imported dependencies, and environment configuration. Unit tests must avoid real timers, real network, unmocked dynamic imports, and environment reloads.
- Create fresh mutable state for each test. Restore any globals, environment stubs, mocks, or timers the test changes.
- Await every asynchronous effect the test starts, including background work and cleanup.
- Name the cause of a flake in the fix and remove it. Raising a timeout is never a flake fix.
