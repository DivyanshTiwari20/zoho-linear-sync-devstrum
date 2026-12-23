# PROGRESS.md

## Current phase
Phase 6 complete. All phases done; ready for developer review and live verification.

## Session instructions
- Developer asked to update the project name to `zoho-linear-sync` and use `wrangler.jsonc` with `@cloudflare/vitest-plugin`.
- Developer asked to run all phases 1-6 continuously in this session, type check and test after each phase, update this file, and commit locally. Developer later updated the rule to allow `git push` to their personal repository when explicitly requested.
- If an API is unverified, keep `DRY_RUN` on and record it here.

## Done
- Phase 1 (`e8d7b9f`): updated `SPEC.md` name and tooling references; added `package.json` scripts, strict `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `.dev.vars.example`, `AGENTS.md`, `PROGRESS.md`.
- Phase 2 (`2b187dc`): implemented `src/types.ts`, `src/config.ts`, `src/ids.ts`, `src/policy.ts`, `src/format.ts` and 37 tests.
- Phase 3 (`c6faf94`): implemented `src/desk.ts` and `test/desk.test.ts` (17 new tests).
- Phase 4: implemented `src/linear.ts` and `test/linear.test.ts` (16 new tests). Typecheck passed; 6 test files, 70 tests passed.
- Phase 5: implemented `src/alert.ts`, `src/sync.ts`, `src/inbox.ts`, `src/index.ts`, `test/fakes.ts`, `test/alert.test.ts`, `test/sync.test.ts`, `test/inbox.test.ts`, and `test/index.test.ts`. Typecheck passed; 10 test files, 93 tests passed. Required scenarios covered: duplicate ticket/reply prevention, pre-start filtering, unknown-client routing, dry-run zero writes, retry/backoff, thread filtering, lock concurrency/expiry, SQLite state/queue/token persistence, safe config failure, and alert threshold/one-alert behavior. `src/index.ts` now resolves the earlier Vitest warning.
- Phase 6: added `README.md` with setup, environment, local scheduled run, dry-run/go-live checklist, switch-off steps, reliability notes, unverified API points, and SPEC self-review. Final `npm run check` passed: typecheck clean; 10 test files, 93 tests passed. Dry-run summary logging was also limited to per-ticket required fields only.
- Verified Zoho docs:
  - OAuth refresh: `POST {accounts}/oauth/v2/token`, form body or query; `grant_type=refresh_token`, `client_id`, `client_secret`, `refresh_token`; response `access_token`, `expires_in`, `token_type`, `api_domain`; request body supported.
  - Ticket search: `GET /tickets/search` with `from` 0-999, `limit` 1-100, `sortBy=modifiedTime`, `modifiedTimeRange=<ISO>,<ISO>`. Search is capped at 1000 records per range, so the client splits the time range in half when a scan fills all 10 pages.
  - Ticket fields: `id`, `ticketNumber`, `subject`, `priority`, `createdTime`, `modifiedTime`, `threadCount`, `customerResponseTime`, `status`, `statusType`, `channel`, `email`, `webUrl`, `accountId`, nested `contact.account.accountName`, `lastThread.{channel,isDraft,isForward,direction}`.
  - Thread list: `GET /tickets/{ticketId}/threads` with `from`, `limit` (max 200), `sortBy=sendDateTime` ascending; fields include `id`, `channel`, `status` (`SUCCESS`/`PENDING`/`FAILED`/`DRAFT`), `direction`, `contentType` (`html`/`plainText` or `text/html`/`text/plain`), `content`, `visibility` (`public`/`private`), `isDescriptionThread`, `isForward`, `attachmentCount`, `attachments`, `createdTime`, `author.type`.
  - Full content: `GET /tickets/{ticketId}/threads/{threadId}/fullContent` returns `plainText`, `content`, `contentType`, `status`, `visibility`, `attachmentCount`, `attachments`, `author`, etc.
  - Account: `GET /accounts/{accountId}` returns `id`, `accountName`; 404 treated as unknown account.
- Verified Linear SDK (`@linear/sdk` 104.3.0 installed types):
  - `IssueCreateInput` accepts optional client-supplied UUID `id`; required `teamId`; supports `title`, `description`, `priority`, `projectId`, `assigneeId`, `stateId`.
  - `CommentCreateInput` accepts optional UUID `id`, plus `issueId` and `body`.
  - `AttachmentCreateInput` requires `issueId`, `url`, `title`; `createAttachment` creates or updates the attachment with the same URL on the same issue.
  - `IssueFilter` supports `id: { eq }` and `attachments: { some: { url: { eq } } }`; `issues` accepts `includeArchived: true`.
  - `Project.leadId` and `Team.triageIssueStateId` / `Team.defaultIssueStateId` are exposed by the SDK; `issue(id)` error behaviour was not relied on.
  - SDK errors are `LinearError` (or subclasses) with `status` and `type`, so the wrapper maps them to safe status/type-only errors and marks rate limits/5xx/network/unknown as retryable.

## Decisions
- Worker name `zoho-linear-sync`; Durable Object binding `SYNC_INBOX`, class `SyncInbox`.
- `wrangler.jsonc` keeps `DRY_RUN="true"`, `SYNC_AGENT_REPLIES="false"`, `MAX_TICKETS_PER_RUN="5"` and India Zoho URLs. Secrets, IDs, `CLIENT_MAP`, and `SYNC_START_AT` are supplied by the developer.
- Use `cloudflare:test` for integration tests and fakes for Zoho/Linear/Slack.
- Config: base Zoho URLs must be HTTPS and have trailing slashes removed; alert webhook is kept exactly as provided after validation. `DRY_RUN` is false only for the exact string `"false"`. `MAX_TICKETS_PER_RUN` accepts 1-100, default 5. `SYNC_AGENT_REPLIES` accepts only `"true"` or `"false"`, default false. CLIENT_MAP keys and IDs are trimmed; duplicate trimmed keys are rejected.
- Routing policy: known client maps to project team with `assignToProjectLead`; unknown client maps to `LINEAR_TRIAGE_TEAM_ID` with no project and Triage state. Linear wrapper adds Triage state when a project has no lead.
- Formatting: output plain text with simple Markdown labels for comments; HTML conversion removes dangerous blocks, images, and anchor hrefs (keeps non-URL link text); quoted-history detection cuts "On ... wrote:", Outlook headers, "Original Message" separators, and trailing `>` quote blocks of at least 2 lines; email text capped at 10,000 chars with `[Message truncated]`.
- IDs use SHA-256 of `ticket:<orgId>:<ticketId>` and `thread:<orgId>:<threadId>`, first 16 bytes with UUID v4 version/variant bits.
- Desk client: cache token with 60s expiry skew; on API 401 clear cache, refresh once, retry once; never output response bodies or secrets in errors; sanitize Zoho error codes to safe tokens. Search caps at 1000 per range and recursively splits the range to avoid loss; thread list caps at 100 pages as a safety guard. Store only author type, not author name/email. Web URLs are restricted to http/https.
- Linear wrapper: `LinearService` wraps a small verified SDK interface; finds issues with `issues` filters by deterministic ID then ticket URL; resolves project lead and team triage/default state; always ensures the link attachment (idempotent by URL); never updates existing issue fields; wraps SDK errors with safe status/type and retryable flag. On create errors it re-checks the deterministic ID/comment ID and counts an existing record as success. Attach failure propagates so state is not saved until link succeeds. `src/linear.ts` uses `LinearClient` directly (no `any`, no cast).
- Sync orchestration: `runSync` receives injected `SyncDesk`, `SyncLinear`, and `SyncStore`; scanning uses a 2-minute overlap before `lastScanAt` (or `SYNC_START_AT` initially) and filters to `createdTime >= SYNC_START_AT` and `channel=EMAIL`. Changed tickets are enqueued by change token (`modifiedTime`, then `customerResponseTime`, then `threads:<threadCount>`); open tracked tickets are re-checked in a rotating batch of 2 each run as a fallback for reply detection. Queue retry backoff starts at 1 minute and caps at 60 minutes. A ticket is removed from the queue only after all issue/comment work and state saves succeed.
- Thread handling: oldest-first thread order; eligible email threads must be non-draft, non-private, non-forward, with an END_USER/AGENT author; AGENT threads are included only when `SYNC_AGENT_REPLIES=true`. The first eligible thread becomes the issue description; each later uncopied eligible thread becomes one deterministic comment. State is saved after issue creation, after each comment, and after updating `lastSeenChange`. Ticket `webUrl` is required. Missing account falls back to Triage. Conservative open-ticket check treats `status`/`statusType` of closed or resolved as closed; all others open.
- Dry run: `runSync` performs only reads (search, state/account/settings lookups) and logs exactly `{ticketNumber, action, projectId, assigneeId, priority}`. It makes no queue, state, watermark, failure, or Linear writes.
- Durable Object: `SyncInbox` stores metadata, queue, and ticket states in SQLite; run lock TTL is 5 minutes and lock release verifies the owner; token cache is stored in metadata; failures count consecutively. Worker scheduled handler parses config before touching the DO and never calls it on invalid/missing config. DO internal `POST /run` re-parses config, runs sync, and applies failure tracking only in live mode. Failure state resets only after a successful run that is not merely waiting on pending retries (`remaining === 0 || processed > 0`), so idle backoff runs do not erase a failure streak.
- Alerts: after 5 consecutive failed live runs, send one Slack-compatible `{text}` webhook containing only failed-run count, processed/failed/remaining counts, and safe error type. Mark alerted only when the webhook returns OK; reset after a successful run. Missing webhook or webhook failure never throws.

## Open questions / unverified API points
- Zoho: whether a new client reply updates ticket `modifiedTime` is unverified without real API calls; the rotating tracked-ticket re-check is implemented as the safe fallback.
- Zoho: exact closed-status values are unverified; conservative open check treats `closed`/`resolved` as closed, otherwise open.
- Linear: exact duplicate-ID error text is not relied on; recovery uses a lookup after create errors. `createAttachment` same-URL update semantics are documented by the installed SDK.
- Cloudflare: verify Workers subrequest limits by plan and keep per-run request budget conservative.
- Confirm how agent replies should be selected when `SYNC_AGENT_REPLIES="true"` (implemented as email-channel, non-private, non-draft, non-forward threads authored by AGENT, labeled Team).
- Live end-to-end verification and any real `DRY_RUN="false"` enablement remain for the developer after reviewing API details.

## Next step
Developer review: follow `README.md`, verify the unverified API points against a safe dry-run/live setup, and deploy only when ready. Keep `DRY_RUN="true"` until live verification is approved.
