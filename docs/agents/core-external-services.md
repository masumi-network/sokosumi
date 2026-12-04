# Core external services

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies: reading Blob files or calling Composio tools.
Paths are relative to `apps/core/` unless stated otherwise.

## File/Blob Resources

- Files have different behaviors based on `origin`:
  - `INPUT` files require `fileUrl` (uploaded to storage)
  - `OUTPUT` files require `sourceUrl` (external URLs from agent results)
- Files are scoped to users and jobs
- Always verify user ownership before returning file data
- Do not fetch the same public Blob URL on every request. Vercel's firewall answers a burst of server reads of `*.public.blob.vercel-storage.com` with `403` and `x-vercel-mitigated: challenge`, while curl from the same machine still gets `200`, so the value vanishes now and then without an error. Cache reads of content-addressed files (`readDesignMdContent` caches by URL) or store the derived value in the database.

## Composio tools

- Read a toolkit's real contract from the API before coding against it, not from Composio's docs or a summary of them: those miss tools and get casing and units wrong. `GET https://backend.composio.dev/api/v3/tools?toolkit_slug=<slug>&limit=500&toolkit_versions=latest` lists the tools, and `GET …/api/v3/tools/<SLUG>?toolkit_versions=latest&version=latest` gives `input_parameters` and `output_parameters`. Without `toolkit_versions=latest` the list is an old base set. Make test fixtures match `output_parameters`.
