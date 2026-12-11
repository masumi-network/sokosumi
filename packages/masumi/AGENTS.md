# Masumi Package Agent Guidelines

`@sokosumi/masumi`: Masumi protocol utilities (agent, payment, and registry clients, hash functions, schemas, types) and Masumi-hosted tool clients (`tools/`, DESIGN.md). Subpath exports are listed in `package.json`.

## Key Conventions

### Error Handling

- Use **neverthrow** (`ok` / `err` / `Result` from `"neverthrow"`).
- Client methods return `Result` instead of throwing
- Error types: `http_error`, `json_parse_error`, `schema_validation_error`, `network_error`

### Schema Validation

- Use Zod for all schema validation
- Schemas match the Masumi protocol specification
- Parse responses with `.safeParse()` for error handling

### URL Handling

- Validate agent API base URLs (no query strings, no hashes)
- Support HTTP and HTTPS protocols

### Hashing

`hashInputDeprecated` is an internal fallback for verifying old input hashes. Keep it; do not delete it. New code uses `hashInput`.

## Do

- Validate all external responses with Zod schemas
- Use the agent client factory for all agent API calls
- Hash inputs/results with the provided hash functions

## Don't

- Throw errors from client methods (use `Result` instead)
- Access agent APIs directly without validation
- Modify hash algorithms without updating verification
- Delete `hashInputDeprecated` (internal verification fallback, not a removal item)
