import { DurableObject } from "cloudflare:workers";
import { handleRunFailure, handleRunSuccess } from "./alert";
import type { FailureTracker, FailureState } from "./alert";
import { ConfigError, parseConfig } from "./config";
import { DeskClient } from "./desk";
import type { CachedToken, TokenCache } from "./desk";
import { LinearService } from "./linear";
import { classifyError, runSync } from "./sync";
import type {
  RunSyncResult,
  SyncStore,
  TicketQueueItem,
  TrackedTicketSnapshot,
} from "./sync";
import type { AppConfig, Env, TicketState, ZohoTicket } from "./types";

export const LOCK_TTL_MS = 5 * 60_000;

export function shouldResetFailureState(result: RunSyncResult): boolean {
  return result.ok && (result.remaining === 0 || result.processed > 0);
}

type MetaRow = { value: string };
type QueueRow = {
  ticket_json: string;
  enqueued_at: number;
  attempts: number;
  next_attempt_at: number;
  last_error: string | null;
};
type StateRow = {
  issue_id: string;
  copied_thread_ids: string;
  last_seen_change: string;
};
type TrackedRow = {
  ticket_id: string;
  ticket_json: string;
};
type CountRow = { count: number };

function parseTicketJson(text: string): ZohoTicket {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Stored ticket JSON is invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Stored ticket JSON is invalid");
  }
  const id = (value as { id?: unknown }).id;
  if (typeof id !== "string" || id.trim() === "") {
    throw new Error("Stored ticket is missing an id");
  }
  return value as ZohoTicket;
}

function parseThreadIds(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Stored copied thread IDs are invalid");
  }
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string")) {
    throw new Error("Stored copied thread IDs are invalid");
  }
  return value;
}

export class SyncInbox
  extends DurableObject<Env>
  implements SyncStore, TokenCache, FailureTracker
{
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS queue (
        ticket_id TEXT PRIMARY KEY,
        ticket_json TEXT NOT NULL,
        enqueued_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL,
        last_error TEXT
      )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS ticket_states (
        ticket_id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL,
        copied_thread_ids TEXT NOT NULL,
        last_seen_change TEXT NOT NULL,
        ticket_json TEXT NOT NULL,
        is_open INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        checked_at INTEGER NOT NULL
      )`,
    );
  }

  private getMeta(key: string): string | null {
    const rows = this.sql
      .exec<MetaRow>("SELECT value FROM metadata WHERE key = ?", key)
      .toArray();
    return rows[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      `INSERT INTO metadata (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }

  private deleteMeta(key: string): void {
    this.sql.exec("DELETE FROM metadata WHERE key = ?", key);
  }

  acquireRunLock(owner: string, nowMs: number, ttlMs: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const currentOwner = this.getMeta("lock_owner");
      const expiresAt = Number(this.getMeta("lock_expires_at") ?? "0");
      if (currentOwner !== null && Number.isFinite(expiresAt) && expiresAt > nowMs) {
        return false;
      }
      this.setMeta("lock_owner", owner);
      this.setMeta("lock_expires_at", String(nowMs + ttlMs));
      return true;
    });
  }

  releaseRunLock(owner: string): void {
    this.ctx.storage.transactionSync(() => {
      if (this.getMeta("lock_owner") === owner) {
        this.deleteMeta("lock_owner");
        this.deleteMeta("lock_expires_at");
      }
    });
  }

  async getToken(): Promise<CachedToken | null> {
    const raw = this.getMeta("zoho_token");
    if (raw === null) {
      return null;
    }
    try {
      const value: unknown = JSON.parse(raw) as unknown;
      if (typeof value !== "object" || value === null) {
        return null;
      }
      const token = value as { accessToken?: unknown; expiresAt?: unknown };
      if (
        typeof token.accessToken !== "string" ||
        token.accessToken.trim() === "" ||
        typeof token.expiresAt !== "number" ||
        !Number.isFinite(token.expiresAt)
      ) {
        return null;
      }
      return { accessToken: token.accessToken, expiresAt: token.expiresAt };
    } catch {
      return null;
    }
  }

  async setToken(token: CachedToken | null): Promise<void> {
    if (token === null) {
      this.deleteMeta("zoho_token");
      return;
    }
    this.setMeta("zoho_token", JSON.stringify(token));
  }

  async getLastScanAt(): Promise<number | null> {
    const raw = this.getMeta("last_scan_at");
    if (raw === null) {
      return null;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  async setLastScanAt(atMs: number): Promise<void> {
    this.setMeta("last_scan_at", String(atMs));
  }

  async getTicketState(ticketId: string): Promise<TicketState | null> {
    const rows = this.sql
      .exec<StateRow>(
        `SELECT issue_id, copied_thread_ids, last_seen_change
         FROM ticket_states WHERE ticket_id = ?`,
        ticketId,
      )
      .toArray();
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      issueId: row.issue_id,
      copiedThreadIds: parseThreadIds(row.copied_thread_ids),
      lastSeenChange: row.last_seen_change,
    };
  }

  async saveTicketState(
    ticketId: string,
    state: TicketState,
    ticket: ZohoTicket,
    open: boolean,
    nowMs: number,
  ): Promise<void> {
    this.sql.exec(
      `INSERT INTO ticket_states (
         ticket_id, issue_id, copied_thread_ids, last_seen_change,
         ticket_json, is_open, updated_at, checked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(ticket_id) DO UPDATE SET
         issue_id = excluded.issue_id,
         copied_thread_ids = excluded.copied_thread_ids,
         last_seen_change = excluded.last_seen_change,
         ticket_json = excluded.ticket_json,
         is_open = excluded.is_open,
         updated_at = excluded.updated_at`,
      ticketId,
      state.issueId,
      JSON.stringify(state.copiedThreadIds),
      state.lastSeenChange,
      JSON.stringify(ticket),
      open ? 1 : 0,
      nowMs,
    );
  }

  async enqueueTicket(ticket: ZohoTicket, nowMs: number): Promise<void> {
    this.sql.exec(
      `INSERT INTO queue (
         ticket_id, ticket_json, enqueued_at, attempts, next_attempt_at, last_error
       ) VALUES (?, ?, ?, 0, ?, NULL)
       ON CONFLICT(ticket_id) DO UPDATE SET ticket_json = excluded.ticket_json`,
      ticket.id,
      JSON.stringify(ticket),
      nowMs,
      nowMs,
    );
  }

  async listDueQueue(nowMs: number, limit: number): Promise<TicketQueueItem[]> {
    const rows = this.sql
      .exec<QueueRow>(
        `SELECT ticket_json, enqueued_at, attempts, next_attempt_at, last_error
         FROM queue
         WHERE next_attempt_at <= ?
         ORDER BY enqueued_at ASC, ticket_id ASC
         LIMIT ?`,
        nowMs,
        limit,
      )
      .toArray();
    return rows.map((row) => ({
      ticket: parseTicketJson(row.ticket_json),
      enqueuedAt: row.enqueued_at,
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
      lastError: row.last_error,
    }));
  }

  async removeQueueItem(ticketId: string): Promise<void> {
    this.sql.exec("DELETE FROM queue WHERE ticket_id = ?", ticketId);
  }

  async failQueueItem(
    ticketId: string,
    attempts: number,
    nextAttemptAt: number,
    errorType: string,
  ): Promise<void> {
    this.sql.exec(
      `UPDATE queue
       SET attempts = ?, next_attempt_at = ?, last_error = ?
       WHERE ticket_id = ?`,
      attempts,
      nextAttemptAt,
      errorType,
      ticketId,
    );
  }

  async countQueue(): Promise<number> {
    const rows = this.sql
      .exec<CountRow>("SELECT COUNT(*) AS count FROM queue")
      .toArray();
    return rows[0]?.count ?? 0;
  }

  async listTrackedTicketsForCheck(limit: number): Promise<TrackedTicketSnapshot[]> {
    const rows = this.sql
      .exec<TrackedRow>(
        `SELECT ticket_id, ticket_json
         FROM ticket_states
         WHERE is_open = 1
         ORDER BY checked_at ASC, ticket_id ASC
         LIMIT ?`,
        limit,
      )
      .toArray();
    return rows.map((row) => ({
      ticketId: row.ticket_id,
      ticket: parseTicketJson(row.ticket_json),
    }));
  }

  async markTrackedTicketChecked(ticketId: string, nowMs: number): Promise<void> {
    this.sql.exec(
      "UPDATE ticket_states SET checked_at = ? WHERE ticket_id = ?",
      nowMs,
      ticketId,
    );
  }

  async recordFailure(errorType: string): Promise<FailureState> {
    return this.ctx.storage.transactionSync(() => {
      const raw = this.getMeta("failure_count");
      const current = raw === null ? 0 : Number(raw);
      const count = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
      this.setMeta("failure_count", String(count));
      this.setMeta("last_error_type", errorType);
      return { count, alerted: this.getMeta("alerted") === "true" };
    });
  }

  async markAlerted(): Promise<void> {
    this.setMeta("alerted", "true");
  }

  async resetFailures(): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.deleteMeta("failure_count");
      this.deleteMeta("alerted");
      this.deleteMeta("last_error_type");
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/run") {
      return this.runOnce();
    }
    return new Response("Not found", { status: 404 });
  }

  async runOnce(): Promise<Response> {
    let config: AppConfig;
    try {
      config = parseConfig(this.env);
    } catch (error) {
      if (error instanceof ConfigError) {
        console.error(`zoho-linear-sync config error: ${error.message}`);
      } else {
        console.error("zoho-linear-sync config error");
      }
      return Response.json({ status: "config_error" }, { status: 500 });
    }

    const owner = crypto.randomUUID();
    if (!this.acquireRunLock(owner, Date.now(), LOCK_TTL_MS)) {
      return Response.json({ status: "locked" });
    }

    try {
      const desk = new DeskClient(
        {
          zohoClientId: config.zohoClientId,
          zohoClientSecret: config.zohoClientSecret,
          zohoRefreshToken: config.zohoRefreshToken,
          zohoOrgId: config.zohoOrgId,
          zohoAccountsUrl: config.zohoAccountsUrl,
          zohoApiUrl: config.zohoApiUrl,
        },
        this,
      );
      const linear = LinearService.fromApiKey(config.linearApiKey);

      let result: RunSyncResult;
      try {
        result = await runSync({
          config,
          desk,
          linear,
          store: this,
          now: () => Date.now(),
          log: (event) => console.log(JSON.stringify(event)),
        });
      } catch (error) {
        result = {
          ok: false,
          dryRun: config.dryRun,
          discovered: 0,
          processed: 0,
          failed: 0,
          remaining: 0,
          stoppedEarly: true,
          errorType: classifyError(error),
        };
      }

      if (!config.dryRun) {
        if (!result.ok) {
          await handleRunFailure(
            this,
            config.alertWebhookUrl,
            result.errorType ?? "UnknownError",
            {
              processed: result.processed,
              failed: result.failed,
              remaining: result.remaining,
            },
          );
        } else if (shouldResetFailureState(result)) {
          await handleRunSuccess(this);
        }
      }

      if (!config.dryRun) {
        console.log(
          JSON.stringify({
            event: "sync_run",
            dryRun: config.dryRun,
            ok: result.ok,
            discovered: result.discovered,
            processed: result.processed,
            failed: result.failed,
            remaining: result.remaining,
            stoppedEarly: result.stoppedEarly,
          }),
        );
      }
      return Response.json(
        { status: result.ok ? "ok" : "failed", ...result },
        { status: result.ok ? 200 : 500 },
      );
    } finally {
      this.releaseRunLock(owner);
    }
  }
}
