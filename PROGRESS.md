# PROGRESS.md

## Current phase
Phase 1 in progress: plan, tooling setup, and questions.

## Session instructions
- Developer asked to update the project name to `zoho-linear-sync` and use `wrangler.jsonc` with `@cloudflare/vitest-plugin`.
- Developer asked to run all phases 1-6 continuously in this session, type check and test after each phase, update this file, and make local commits only. Never push.
- If an API is unverified, keep `DRY_RUN` on and record it here.

## Done
- Read `SPEC.md`.
- Updated `SPEC.md` name and tooling references.
- Added `package.json` scripts, strict `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`.
- Added `AGENTS.md` and `PROGRESS.md`.
- Confirmed `@cloudflare/vitest-plugin` exports `cloudflareTest` and accepts `wrangler.configPath`.

## Decisions
- Worker name `zoho-linear-sync`; Durable Object binding `SYNC_INBOX`, class `SyncInbox`.
- `wrangler.jsonc` keeps `DRY_RUN="true"`, `SYNC_AGENT_REPLIES="false"`, `MAX_TICKETS_PER_RUN="5"` and India Zoho URLs. Secrets, IDs, `CLIENT_MAP`, and `SYNC_START_AT` are supplied by the developer.
- Use `cloudflare:test` for integration tests and fakes for Zoho/Linear/Slack.

## Open questions / unverified API points
- Zoho: whether a new client reply updates ticket `modifiedTime` (cannot verify live without real API; plan a safe latest-thread check fallback for tracked open tickets).
- Zoho: confirm exact ticket search response fields for account reference and web URL, and the shape of `lastThread`.
- Zoho: confirm thread-list parameters and whether `limit` is required, plus exact full-content endpoint response fields.
- Linear: confirm remaining fields of `IssueCreateInput` (`teamId`, `projectId`, `stateId`, `priority`), full `CommentCreateInput`, `AttachmentFilter.url`, attachment payload fields, and not-found behaviour of `issue(id)`.
- Cloudflare: verify Workers subrequest limits by plan and keep per-run request budget conservative.
- Confirm how agent replies should be selected when `SYNC_AGENT_REPLIES="true"` (use email-channel, non-private, non-draft threads authored by AGENT, labeled Team).

## Next step
Run type check and smoke test the Vitest Worker setup, commit Phase 1 locally, then implement Phase 2 (`config`, `types`, `ids`, `policy`, `format` + tests).
