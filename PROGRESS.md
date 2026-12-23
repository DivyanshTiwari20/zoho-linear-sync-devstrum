# PROGRESS.md

## Current phase
Phase 3 complete. Next: Phase 4 (Linear client).

## Session instructions
- Developer asked to update the project name to `zoho-linear-sync` and use `wrangler.jsonc` with `@cloudflare/vitest-plugin`.
- Developer asked to run all phases 1-6 continuously in this session, type check and test after each phase, update this file, and make local commits only. Never push.
- If an API is unverified, keep `DRY_RUN` on and record it here.

## Done
- Phase 1 (`e8d7b9f`): updated `SPEC.md` name and tooling references; added `package.json` scripts, strict `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `AGENTS.md`, `PROGRESS.md`.
- Phase 2 (`2b187dc`): implemented `src/types.ts`, `src/config.ts`, `src/ids.ts`, `src/policy.ts`, `src/format.ts` and 37 tests.
- Phase 3: implemented `src/desk.ts` and `test/desk.test.ts` (17 new tests). Typecheck passed; 5 test files, 54 tests passed. (Vitest warning remains until `src/index.ts` exists in Phase 5.)
- Verified Zoho docs:
  - OAuth refresh: `POST {accounts}/oauth/v2/token`, form body or query; `grant_type=refresh_token`, `client_id`, `client_secret`, `refresh_token`; response `access_token`, `expires_in`, `token_type`, `api_domain`; request body supported.
  - Ticket search: `GET /tickets/search` with `from` 0-999, `limit` 1-100, `sortBy=modifiedTime`, `modifiedTimeRange=<ISO>,<ISO>`. Search is capped at 1000 records per range, so the client splits the time range in half when a scan fills all 10 pages.
  - Ticket fields: `id`, `ticketNumber`, `subject`, `priority`, `createdTime`, `modifiedTime`, `threadCount`, `customerResponseTime`, `status`, `statusType`, `channel`, `email`, `webUrl`, `accountId`, nested `contact.account.accountName`, `lastThread.{channel,isDraft,isForward,direction}`.
  - Thread list: `GET /tickets/{ticketId}/threads` with `from`, `limit` (max 200), `sortBy=sendDateTime` ascending; fields include `id`, `channel`, `status` (`SUCCESS`/`PENDING`/`FAILED`/`DRAFT`), `direction`, `contentType` (`html`/`plainText` or `text/html`/`text/plain`), `content`, `visibility` (`public`/`private`), `isDescriptionThread`, `isForward`, `attachmentCount`, `attachments`, `createdTime`, `author.type`.
  - Full content: `GET /tickets/{ticketId}/threads/{threadId}/fullContent` returns `plainText`, `content`, `contentType`, `status`, `visibility`, `attachmentCount`, `attachments`, `author`, etc.
  - Account: `GET /accounts/{accountId}` returns `id`, `accountName`; 404 treated as unknown account.

## Decisions
- Worker name `zoho-linear-sync`; Durable Object binding `SYNC_INBOX`, class `SyncInbox`.
- `wrangler.jsonc` keeps `DRY_RUN="true"`, `SYNC_AGENT_REPLIES="false"`, `MAX_TICKETS_PER_RUN="5"` and India Zoho URLs. Secrets, IDs, `CLIENT_MAP`, and `SYNC_START_AT` are supplied by the developer.
- Use `cloudflare:test` for integration tests and fakes for Zoho/Linear/Slack.
- Config: base Zoho URLs must be HTTPS and have trailing slashes removed; alert webhook is kept exactly as provided after validation. `DRY_RUN` is false only for the exact string `"false"`. `MAX_TICKETS_PER_RUN` accepts 1-100, default 5. `SYNC_AGENT_REPLIES` accepts only `"true"` or `"false"`, default false. CLIENT_MAP keys and IDs are trimmed; duplicate trimmed keys are rejected.
- Routing policy: known client maps to project team with `assignToProjectLead`; unknown client maps to `LINEAR_TRIAGE_TEAM_ID` with no project and Triage state. Linear wrapper will add Triage state when a project has no lead.
- Formatting: output plain text with simple Markdown labels for comments; HTML conversion removes dangerous blocks, images, and anchor hrefs (keeps non-URL link text); quoted-history detection cuts "On ... wrote:", Outlook headers, "Original Message" separators, and trailing `>` quote blocks of at least 2 lines; email text capped at 10,000 chars with `[Message truncated]`.
- IDs use SHA-256 of `ticket:<orgId>:<ticketId>` and `thread:<orgId>:<threadId>`, first 16 bytes with UUID v4 version/variant bits.
- Desk client: cache token with 60s expiry skew; on API 401 clear cache, refresh once, retry once; never output response bodies or secrets in errors; sanitize Zoho error codes to safe tokens. Search caps at 1000 per range and recursively splits the range to avoid loss; thread list caps at 100 pages as a safety guard. Store only author type, not author name/email. Web URLs are restricted to http/https.

## Open questions / unverified API points
- Zoho: whether a new client reply updates ticket `modifiedTime` (cannot verify without real API; plan a safe latest-thread check fallback for tracked open tickets).
- Linear: confirm remaining fields of `IssueCreateInput` (`teamId`, `projectId`, `stateId`, `priority`), full `CommentCreateInput`, `AttachmentFilter.url`, attachment payload fields, and not-found behaviour of `issue(id)`.
- Cloudflare: verify Workers subrequest limits by plan and keep per-run request budget conservative.
- Confirm how agent replies should be selected when `SYNC_AGENT_REPLIES="true"` (use email-channel, non-private, non-draft threads authored by AGENT, labeled Team).

## Next step
Phase 4: verify Linear SDK types/fields, implement `src/linear.ts` (find issue by deterministic ID or ticket URL, resolve project lead and triage state, create issue with link attachment, create comment, idempotency) and tests with a fake SDK.
