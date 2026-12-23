import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SyncInbox, shouldResetFailureState } from "../src/inbox";
import type { RunSyncResult } from "../src/sync";
import type { Env } from "../src/types";
import { makeTicket } from "./fakes";

function freshStub() {
  const runtimeEnv = env as unknown as Env;
  const id = runtimeEnv.SYNC_INBOX.idFromName(crypto.randomUUID());
  return runtimeEnv.SYNC_INBOX.get(id);
}

describe("shouldResetFailureState", () => {
  const base: RunSyncResult = {
    ok: true,
    dryRun: false,
    discovered: 0,
    processed: 0,
    failed: 0,
    remaining: 0,
    stoppedEarly: false,
    errorType: undefined,
  };

  it("resets only after a successful run that is not merely waiting on retries", () => {
    expect(shouldResetFailureState(base)).toBe(true);
    expect(shouldResetFailureState({ ...base, remaining: 1 })).toBe(false);
    expect(shouldResetFailureState({ ...base, remaining: 1, processed: 1 })).toBe(true);
    expect(shouldResetFailureState({ ...base, ok: false, processed: 1 })).toBe(false);
  });
});

describe("SyncInbox Durable Object", () => {
  it("allows only one owner to hold the run lock until expiry or release", async () => {
    const stub = freshStub();

    await runInDurableObject(stub, async (raw) => {
      const inbox = raw as SyncInbox;

      expect(inbox.acquireRunLock("owner-1", 1_000, 100)).toBe(true);
      expect(inbox.acquireRunLock("owner-2", 1_050, 100)).toBe(false);
      expect(inbox.acquireRunLock("owner-2", 1_100, 100)).toBe(true);

      inbox.releaseRunLock("owner-1");
      expect(inbox.acquireRunLock("owner-3", 1_150, 100)).toBe(false);

      inbox.releaseRunLock("owner-2");
      expect(inbox.acquireRunLock("owner-3", 1_150, 100)).toBe(true);
    });
  });

  it("caches and clears the Zoho token in SQLite", async () => {
    const stub = freshStub();

    await runInDurableObject(stub, async (raw) => {
      const inbox = raw as SyncInbox;

      expect(await inbox.getToken()).toBeNull();
      await inbox.setToken({ accessToken: "fake-access-token", expiresAt: 12_345 });
      expect(await inbox.getToken()).toEqual({
        accessToken: "fake-access-token",
        expiresAt: 12_345,
      });
      await inbox.setToken(null);
      expect(await inbox.getToken()).toBeNull();
    });
  });

  it("persists scan metadata, ticket state, checked order, and queue retries", async () => {
    const stub = freshStub();
    const ticket = makeTicket();
    const issueId = "00000000-0000-4000-8000-000000000001";

    await runInDurableObject(stub, async (raw) => {
      const inbox = raw as SyncInbox;

      expect(await inbox.getLastScanAt()).toBeNull();
      await inbox.setLastScanAt(9_000);
      expect(await inbox.getLastScanAt()).toBe(9_000);

      const state = {
        issueId,
        copiedThreadIds: ["thread-1"],
        lastSeenChange: "2026-01-01T10:00:00.000Z",
      };
      await inbox.saveTicketState(ticket.id, state, ticket, true, 1_000);
      expect(await inbox.getTicketState(ticket.id)).toEqual(state);
      const tracked = await inbox.listTrackedTicketsForCheck(5);
      expect(tracked).toHaveLength(1);
      expect(tracked[0]?.ticketId).toBe(ticket.id);
      expect(tracked[0]?.ticket.subject).toBe("Need help");
      await inbox.markTrackedTicketChecked(ticket.id, 5_000);

      await inbox.enqueueTicket(ticket, 1_000);
      expect(await inbox.countQueue()).toBe(1);
      let due = await inbox.listDueQueue(1_000, 5);
      expect(due).toHaveLength(1);
      expect(due[0]?.attempts).toBe(0);
      expect(due[0]?.ticket.id).toBe(ticket.id);

      await inbox.failQueueItem(ticket.id, 1, 2_000, "ZohoHttp500");
      expect(await inbox.listDueQueue(1_500, 5)).toEqual([]);
      await inbox.enqueueTicket({ ...ticket, subject: "Updated subject" }, 1_500);
      due = await inbox.listDueQueue(2_000, 5);
      expect(due).toHaveLength(1);
      expect(due[0]?.attempts).toBe(1);
      expect(due[0]?.nextAttemptAt).toBe(2_000);
      expect(due[0]?.lastError).toBe("ZohoHttp500");
      expect(due[0]?.ticket.subject).toBe("Updated subject");

      await inbox.removeQueueItem(ticket.id);
      expect(await inbox.countQueue()).toBe(0);

      await inbox.saveTicketState(ticket.id, { ...state, lastSeenChange: "newer" }, ticket, false, 2_000);
      expect(await inbox.listTrackedTicketsForCheck(5)).toEqual([]);
    });
  });

  it("tracks consecutive failures and alert state across calls", async () => {
    const stub = freshStub();

    await runInDurableObject(stub, async (raw) => {
      const inbox = raw as SyncInbox;

      expect(await inbox.recordFailure("ZohoHttp500")).toEqual({ count: 1, alerted: false });
      await inbox.markAlerted();
      expect(await inbox.recordFailure("ZohoHttp500")).toEqual({ count: 2, alerted: true });
      await inbox.resetFailures();
      expect(await inbox.recordFailure("UnknownError")).toEqual({ count: 1, alerted: false });
    });
  });

  it("returns 404 for unknown Durable Object paths without parsing config", async () => {
    const response = await freshStub().fetch("https://sync-inbox/unknown");

    expect(response.status).toBe(404);
  });
});
