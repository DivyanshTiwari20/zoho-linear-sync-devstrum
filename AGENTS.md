# AGENTS.md

## Project goal
`zoho-linear-sync` is a small Cloudflare Worker that copies new Zoho Desk (India) email tickets into Linear issues and later client email replies into comments on the same issue. Sync is one-way: Zoho Desk -> Linear.

## Read first
Read `SPEC.md` and `PROGRESS.md` before doing anything.

## Hard rules
- Never run `wrangler deploy` or `wrangler secret`. `git push` is allowed to the developer's personal repository when explicitly requested.
- Never open, print, or edit `.dev.vars`.
- Never call real Zoho, Linear, or Slack APIs. Tests use fakes.
- Never hardcode keys, IDs, organisation URLs, client names, or person names.
- Never log email bodies, email addresses, subjects, tokens, or request headers.
- Never invent an API field or endpoint. Check official docs or installed types. If unverified, record it and choose the safest behaviour.
- Use strict TypeScript, no `any`, and keep files small.
- Keep `DRY_RUN` on (`"true"`) unless the developer explicitly changes it after verifying the API details.

## Commands
- Type check: `npm run typecheck`
- Tests: `npm test`
- Both: `npm run check`

## Folder map
- `src/index.ts`: scheduled handler and Worker export.
- `src/config.ts`: env validation.
- `src/types.ts`: shared types.
- `src/desk.ts`: Zoho client.
- `src/linear.ts`: Linear client wrapper.
- `src/policy.ts`: routing and priority mapping.
- `src/format.ts`: HTML-to-text and message formatting.
- `src/ids.ts`: deterministic UUIDs.
- `src/sync.ts`: sync orchestration using injected Desk, Linear, and store.
- `src/inbox.ts`: SQLite-backed Durable Object state, queue, lock, and token cache.
- `src/alert.ts`: failure alert webhook.
- `test/`: tests and fakes.
- `wrangler.jsonc`, `tsconfig.json`, `vitest.config.ts`: tooling setup.
