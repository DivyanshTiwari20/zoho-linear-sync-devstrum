# zoho-linear-sync-devstrum

A small Cloudflare Worker that copies new Zoho Desk (India) email tickets into Linear and adds later email replies as comments on the same Linear issue. Sync is one-way: **Zoho Desk -> Linear**.

## What it does

- Runs on a Cron Trigger every minute.
- Uses one SQLite-backed Durable Object named `SyncInbox` for state, queue, run lock, token cache, and failure count.
- Finds email tickets created at or after `SYNC_START_AT`.
- Creates one Linear issue for a new ticket, with the first email as the description.
- Routes known clients to their Linear project/team and project lead.
- Routes unknown clients to `LINEAR_TRIAGE_TEAM_ID` with no project and no assignee; a project without a lead is left unassigned and uses Triage state.
- Adds later eligible replies as Linear comments, oldest first.
- Uses deterministic IDs and checks existing Linear issues/attachments so retries and lost memory do not create duplicates.
- Keeps failed tickets in a persistent queue and retries with backoff.
- Stops early on Zoho/Linear 429 or 5xx and retries on the next run.
- Sends one webhook alert after 5 failed live runs in a row; resets after a successful run.
- `DRY_RUN` defaults to `true`: no Linear writes and no synced state.

Out of scope: Linear-to-Zoho sync, email sending, status sync, AI, file upload, and importing old tickets. Attachments are only counted as `Attachments: N (see Zoho)`.

## Requirements

- Node.js and npm (project developed with Node 24).
- A Cloudflare account with Workers and Durable Objects available.
- Zoho Desk OAuth credentials with read access to the required Desk data.
- A Linear API key, Triage team ID, and project/team IDs for `CLIENT_MAP`.
- Optional Slack incoming webhook for failure alerts.

Do not commit `.dev.vars`. It is listed in `.gitignore`.

## Setup

1. Install dependencies:

   ```powershell
   npm install
   ```

2. Copy `.dev.vars.example` to `.dev.vars` and fill in local values.
   The example contains fake values only. Keep `DRY_RUN=true` until you have verified the setup.

3. Check types and run tests:

   ```powershell
   npm run typecheck
   npm test
   npm run check
   ```

   Tests use fake Zoho, Linear, and Slack behavior. They do not call real APIs.

## Configuration

`wrangler.jsonc` sets the default non-secret values, including `DRY_RUN="true"`, `SYNC_AGENT_REPLIES="false"`, `MAX_TICKETS_PER_RUN="5"`, and the India Zoho base URLs.

| Variable | Meaning |
|---|---|
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` | Zoho OAuth credentials |
| `ZOHO_ORG_ID` | Zoho Desk organisation ID, sent as `orgId` |
| `ZOHO_ACCOUNTS_URL` | Zoho accounts base URL, for example the India endpoint |
| `ZOHO_API_URL` | Zoho Desk API base URL, for example the India endpoint |
| `LINEAR_API_KEY` | Linear API key used by the Linear SDK |
| `LINEAR_TRIAGE_TEAM_ID` | Linear team for unknown clients |
| `CLIENT_MAP` | JSON object mapping exact Zoho account names to `teamId` and `projectId` |
| `SYNC_START_AT` | ISO date-time; only tickets created at or after this are synced |
| `DRY_RUN` | Writes happen only when exactly `"false"`; default `"true"` |
| `SYNC_AGENT_REPLIES` | `"true"` includes eligible agent email replies as comments; default `"false"` |
| `MAX_TICKETS_PER_RUN` | Maximum queued tickets processed per live run (1-100; default 5) |
| `ALERT_WEBHOOK_URL` | Optional Slack incoming webhook URL |

`CLIENT_MAP` example:

```json
{
  "Example Client": {
    "teamId": "00000000-0000-4000-8000-000000000001",
    "projectId": "00000000-0000-4000-8000-000000000002"
  }
}
```

The account name must match the Zoho account name. Missing or empty `CLIENT_MAP` entries are rejected at startup.

## Local run

Start the Worker locally with the scheduled test route:

```powershell
npx wrangler dev --test-scheduled
```

Then open the local `/__scheduled` route reported by Wrangler to trigger the scheduled handler. All ordinary HTTP requests return `404` by design.

Local runs use the values in `.dev.vars`. Even with `DRY_RUN=true`, a local run can make read-only Zoho/Linear calls if real credentials are present. Use the test suite for offline verification.

## Dry run and go-live checklist

1. Keep `DRY_RUN="true"` while verifying configuration.
2. Confirm `SYNC_START_AT` is the intended cutoff. Tickets created before it are ignored.
3. Confirm `CLIENT_MAP` account names exactly match Zoho account names and point to the intended Linear team/project.
4. Confirm `LINEAR_TRIAGE_TEAM_ID` and project leads are set as expected.
5. Trigger a dry run and check the safe log fields only: `ticketNumber`, `action`, `projectId`, `assigneeId`, `priority`.
6. Confirm dry run made no Linear writes and did not create synced ticket state.
7. Verify API behavior that cannot be proven by the local test fakes (see "Unverified API points" below).
8. Switch `DRY_RUN` to `"false"` only when you are ready to write to Linear, then deploy.
9. Set production secrets through Cloudflare's secret management. Never commit secrets or `.dev.vars`.
10. Watch the first few live runs, check Linear issues/comments, and optionally configure `ALERT_WEBHOOK_URL`.

## How to switch off

- To stop Linear writes quickly, set `DRY_RUN` back to `"true"` in the deployed configuration. The Worker keeps reading and logging dry-run summaries but makes no Linear writes and saves no synced state.
- To stop the schedule completely, remove or disable the Cron Trigger in `wrangler.jsonc` and redeploy.
- Do not delete the Durable Object or its storage unless you intentionally want to reset sync memory. With memory wiped, deterministic issue IDs and Zoho ticket URL checks are used to find existing issues, but keeping state is safer.

## Reliability and behavior notes

- **Lock:** one run at a time, with a 5-minute expiry so a crash cannot block forever.
- **Deduplication:** issue IDs are derived from `ticket:<orgId>:<ticketId>`; comment IDs use `thread:<orgId>:<threadId>`. Existing issues are also checked by their Zoho ticket URL.
- **Queue:** a ticket leaves the queue only after all required work succeeds. Failed items are retried with increasing backoff up to one hour.
- **Reply detection:** scans use a small time overlap. As a fallback for unverified Zoho reply-modified-time behavior, open tracked tickets are re-checked in rotating small batches.
- **Thread filtering:** only email-channel threads are considered; drafts, private items, and forwards are skipped. The first eligible email becomes the issue description. `SYNC_AGENT_REPLIES="false"` skips agent replies.
- **Logging:** logs contain counts, IDs, and safe error codes/categories, not email bodies, subjects, addresses, tokens, or request headers.
- **Email content:** HTML is converted to plain text; scripts, styles, images, tracking links, and clearly detectable quoted history are removed; text is capped at 10,000 characters.

## Unverified API points and fallbacks

- **Zoho reply changes:** whether a client reply always updates ticket `modifiedTime` cannot be verified without real API calls. Fallback: rotating re-checks of open tracked tickets.
- **Zoho closed statuses:** exact closed-status values are not verified. Conservative rule: `closed` or `resolved` in `status`/`statusType` means closed; otherwise open.
- **Linear duplicate errors:** exact duplicate-ID error text is not relied on. After a create error, the wrapper re-checks the deterministic ID/comment ID and treats an existing record as success.
- **Workers subrequest limits:** plan limits were not verified. Per-run ticket processing is capped, and retryable 429/5xx responses stop the run early. Check your Cloudflare plan limits before heavy use.
- **No live verification:** all tests use fakes; no real Zoho, Linear, or Slack API calls were made.

## Self-review against `SPEC.md`

- Sections 0-9 reviewed. No known missing code requirement.
- Required test scenarios are covered in the test suite: duplicate ticket/reply handling, start-time filtering, unknown-client routing, project-without-lead behavior, dry-run zero writes, Linear failure retry, memory-wipe issue lookup, concurrent-run lock, HTML script/image cleanup, missing-config safe error, and alert behavior.
- Remaining limits are the unverified API points listed above and the deliberate out-of-scope items from the specification.
