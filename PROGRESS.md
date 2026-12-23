# PROGRESS.md

## Current phase
Phase 2 complete. Next: Phase 3 (Zoho client).

## Session instructions
- Developer asked to update the project name to `zoho-linear-sync` and use `wrangler.jsonc` with `@cloudflare/vitest-plugin`.
- Developer asked to run all phases 1-6 continuously in this session, type check and test after each phase, update this file, and make local commits only. Never push.
- If an API is unverified, keep `DRY_RUN` on and record it here.

## Done
- Phase 1 (`e8d7b9f`): updated `SPEC.md` name and tooling references; added `package.json` scripts, strict `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `AGENTS.md`, `PROGRESS.md`.
- Confirmed `@cloudflare/vitest-plugin` exports `cloudflareTest` and accepts `wrangler.configPath`.
- Phase 2: implemented `src/types.ts`, `src/config.ts`, `src/ids.ts`, `src/policy.ts`, `src/format.ts` and tests in `test/config.test.ts`, `test/ids.test.ts`, `test/policy.test.ts`, `test/format.test.ts`.
- Phase 2 check: typecheck passed; 4 test files, 37 tests passed. (Vitest prints a warning until `src/index.ts` exists in Phase 5.)

## Decisions
- Worker name `zoho-linear-sync`; Durable Object binding `SYNC_INBOX`, class `SyncInbox`.
- `wrangler.jsonc` keeps `DRY_RUN="true"`, `SYNC_AGENT_REPLIES="false"`, `MAX_TICKETS_PER_RUN="5"` and India Zoho URLs. Secrets, IDs, `CLIENT_MAP`, and `SYNC_START_AT` are supplied by the developer.
- Use `cloudflare:test` for integration tests and fakes for Zoho/Linear/Slack.
- Config: base Zoho URLs must be HTTPS and have trailing slashes removed; alert webhook is kept exactly as provided after validation. `DRY_RUN` is false only for the exact string `"false"`. `MAX_TICKETS_PER_RUN` accepts 1-100, default 5. `SYNC_AGENT_REPLIES` accepts only `"true"` or `"false"`, default false. CLIENT_MAP keys and IDs are trimmed; duplicate trimmed keys are rejected.
- Routing policy: known client maps to project team with `assignToProjectLead`; unknown client maps to `LINEAR_TRIAGE_TEAM_ID` with no project and Triage state. Linear wrapper will add Triage state when a project has no lead.
- Formatting: output plain text with simple Markdown labels for comments; HTML conversion removes dangerous blocks, images, and anchor hrefs (keeps non-URL link text); quoted-history detection cuts "On ... wrote:", Outlook headers, "Original Message" separators, and trailing `>` quote blocks of at least 2 lines; email text capped at 10,000 chars with `[Message truncated]`.
- IDs use SHA-256 of `ticket:<orgId>:<ticketId>` and `thread:<orgId>:<threadId>`, first 16 bytes with UUID v4 version/variant bits.

## Open questions / unverified API points
- Zoho: whether a new client reply updates ticket `modifiedTime` (cannot verify live without real API; plan a safe latest-thread check fallback for tracked open tickets).
- Zoho: confirm exact ticket search response fields for account reference and web URL, and the shape of `lastThread`.
- Zoho: confirm thread-list parameters and whether `limit` is required, plus exact full-content endpoint response fields.
- Linear: confirm remaining fields of `IssueCreateInput` (`teamId`, `projectId`, `stateId`, `priority`), full `CommentCreateInput`, `AttachmentFilter.url`, attachment payload fields, and not-found behaviour of `issue(id)`.
- Cloudflare: verify Workers subrequest limits by plan and keep per-run request budget conservative.
- Confirm how agent replies should be selected when `SYNC_AGENT_REPLIES="true"` (use email-channel, non-private, non-draft threads authored by AGENT, labeled Team).

## Next step
Phase 3: verify Zoho Desk API fields from official docs, implement `src/desk.ts` (OAuth token refresh, ticket search pagination, account lookup, thread list/full content) and tests with fake fetch.
