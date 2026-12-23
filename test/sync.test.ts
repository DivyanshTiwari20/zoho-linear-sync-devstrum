import { describe, expect, it } from "vitest";
import { LinearClientError } from "../src/linear";
import { backoffMs, runSync } from "../src/sync";
import type { RunSyncDeps } from "../src/sync";
import {
  FakeDesk,
  FakeLinear,
  MemoryStore,
  collectLogs,
  makeConfig,
  makeTicket,
  thread,
} from "./fakes";

interface TestDeps extends RunSyncDeps {
  desk: FakeDesk;
  linear: FakeLinear;
  store: MemoryStore;
}

function setup(
  overrides: Partial<Pick<RunSyncDeps, "config" | "log">> = {},
  nowMs = Date.parse("2026-01-02T00:00:00.000Z"),
): TestDeps {
  return {
    config: overrides.config ?? makeConfig(),
    desk: new FakeDesk(),
    linear: new FakeLinear(),
    store: new MemoryStore(),
    now: () => nowMs,
    log: overrides.log,
  };
}

function seedFirstEmail(deps: TestDeps, ticket = makeTicket()): void {
  deps.desk.tickets = [ticket];
  deps.desk.threadsByTicket.set(ticket.id, [thread()]);
}

describe("runSync", () => {
  it("processes the same ticket twice without creating a duplicate issue", async () => {
    const deps = setup();
    seedFirstEmail(deps);
    const desk = deps.desk as FakeDesk;
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;

    const first = await runSync(deps);
    const second = await runSync(deps);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(linear.issues).toHaveLength(1);
    expect(linear.comments).toHaveLength(0);
    expect(store.states.size).toBe(1);
    const state = await store.getTicketState("ticket-1");
    expect(state?.copiedThreadIds).toEqual(["thread-1"]);
    expect(desk.listThreadsCalls.length).toBeGreaterThan(0);
  });

  it("creates one comment per new reply and does not duplicate it on later runs", async () => {
    const deps = setup();
    const ticket = makeTicket();
    seedFirstEmail(deps, ticket);
    const desk = deps.desk as FakeDesk;
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;

    await runSync(deps);
    const reply = thread({
      id: "thread-2",
      plainText: "Client follow-up",
      createdTime: "2026-01-01T11:00:00.000Z",
    });
    const updated = {
      ...ticket,
      modifiedTime: "2026-01-01T11:00:00.000Z",
      threadCount: 2,
    };
    desk.tickets = [updated];
    desk.threadsByTicket.set(ticket.id, [thread(), reply]);
    desk.fullContent.set(reply.id, reply);

    const second = await runSync(deps);
    const third = await runSync(deps);

    expect(second.ok).toBe(true);
    expect(third.ok).toBe(true);
    expect(linear.issues).toHaveLength(1);
    expect(linear.comments).toHaveLength(1);
    expect(linear.comments[0]?.issueId).toBe(linear.issues[0]?.id);
    expect(linear.comments[0]?.body).toContain("**Client**");
    expect(linear.comments[0]?.body).toContain("Client follow-up");
    expect((await store.getTicketState(ticket.id))?.copiedThreadIds).toEqual([
      "thread-1",
      "thread-2",
    ]);
  });

  it("ignores tickets created before SYNC_START_AT", async () => {
    const deps = setup();
    const ticket = makeTicket({
      createdTime: "2025-12-31T23:59:59.999Z",
      modifiedTime: "2026-01-01T00:00:00.000Z",
    });
    seedFirstEmail(deps, ticket);
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;

    const result = await runSync(deps);

    expect(result.discovered).toBe(0);
    expect(result.processed).toBe(0);
    expect(linear.routes).toHaveLength(0);
    expect(linear.issues).toHaveLength(0);
    expect(store.enqueued).toHaveLength(0);
    expect(store.queue.size).toBe(0);
  });

  it("routes an unknown client to triage with no project or assignee", async () => {
    const deps = setup();
    const ticket = makeTicket({ accountName: undefined, accountId: "account-1" });
    const desk = deps.desk as FakeDesk;
    desk.accounts.set("account-1", { id: "account-1", accountName: "Unknown Client" });
    seedFirstEmail(deps, ticket);
    const linear = deps.linear as FakeLinear;

    await runSync(deps);

    expect(linear.routes).toEqual([
      {
        teamId: "team-triage",
        projectId: null,
        assignToProjectLead: false,
        useTriageState: true,
      },
    ]);
    expect(linear.issues).toHaveLength(1);
    expect(linear.issues[0]?.settings).toEqual({
      teamId: "team-triage",
      projectId: null,
      assigneeId: null,
      stateId: "state-triage",
    });
    expect(linear.issues[0]?.description).toContain("Client: Unknown Client");
  });

  it("in dry-run mode only reads and logs a safe event with no writes", async () => {
    const logs = collectLogs();
    const deps = setup({
      config: makeConfig({ dryRun: true }),
      log: logs.log,
    });
    seedFirstEmail(deps);
    const desk = deps.desk as FakeDesk;
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;

    const result = await runSync(deps);

    expect(result).toMatchObject({
      ok: true,
      dryRun: true,
      discovered: 1,
      processed: 1,
      failed: 0,
      remaining: 0,
    });
    expect(logs.events).toEqual([
      {
        ticketNumber: "1001",
        action: "create_issue",
        projectId: "project-known",
        assigneeId: "lead-1",
        priority: 2,
      },
    ]);
    expect(linear.issues).toHaveLength(0);
    expect(linear.comments).toHaveLength(0);
    expect(desk.listThreadsCalls).toHaveLength(0);
    expect(desk.fullContentCalls).toHaveLength(0);
    expect(store.writes).toEqual([]);
    expect(store.enqueued).toHaveLength(0);
    expect(store.states.size).toBe(0);
    expect(store.queue.size).toBe(0);
    expect(await store.getLastScanAt()).toBeNull();
  });

  it("keeps a failed ticket queued with backoff and succeeds on retry", async () => {
    const startMs = Date.parse("2026-01-02T00:00:00.000Z");
    let nowMs = startMs;
    const deps = setup({}, nowMs);
    deps.now = () => nowMs;
    seedFirstEmail(deps);
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;
    linear.issueError = new LinearClientError("fake upstream body", {
      status: 500,
      retryable: true,
    });

    const failed = await runSync(deps);

    expect(failed.ok).toBe(false);
    expect(failed.processed).toBe(0);
    expect(failed.failed).toBe(1);
    expect(failed.remaining).toBe(1);
    expect(failed.stoppedEarly).toBe(true);
    expect(failed.errorType).toBe("LinearHttp500");
    const queued = store.queue.get("ticket-1");
    expect(queued?.attempts).toBe(1);
    expect(queued?.nextAttemptAt).toBe(startMs + 60_000);
    expect(queued?.lastError).toBe("LinearHttp500");
    expect(store.states.size).toBe(0);
    expect(linear.issues).toHaveLength(0);

    linear.issueError = undefined;
    nowMs = startMs + 30_000;
    const waiting = await runSync(deps);
    expect(waiting.processed).toBe(0);
    expect(waiting.remaining).toBe(1);
    expect(linear.issues).toHaveLength(0);

    nowMs = startMs + 60_000;
    const retried = await runSync(deps);
    expect(retried.ok).toBe(true);
    expect(retried.processed).toBe(1);
    expect(retried.remaining).toBe(0);
    expect(linear.issues).toHaveLength(1);
    expect(store.queue.size).toBe(0);
    expect(store.states.size).toBe(1);
  });

  it("skips draft, private, forwarded, and team threads when agent replies are off", async () => {
    const deps = setup();
    const ticket = makeTicket();
    deps.desk.tickets = [ticket];
    deps.desk.threadsByTicket.set(ticket.id, [
      thread({ id: "thread-1", plainText: "Original client email" }),
      thread({ id: "thread-2", plainText: "Draft text", status: "DRAFT" }),
      thread({ id: "thread-3", plainText: "Private text", isPrivate: true }),
      thread({ id: "thread-4", plainText: "Forwarded text", isForward: true }),
      thread({
        id: "thread-5",
        plainText: "Agent reply",
        author: { type: "AGENT" },
      }),
    ]);
    const linear = deps.linear as FakeLinear;
    const store = deps.store as MemoryStore;

    await runSync(deps);

    expect(linear.issues).toHaveLength(1);
    expect(linear.comments).toHaveLength(0);
    expect(linear.issues[0]?.description).toContain("Original client email");
    expect(linear.issues[0]?.description).not.toContain("Draft text");
    expect(linear.issues[0]?.description).not.toContain("Private text");
    expect(linear.issues[0]?.description).not.toContain("Forwarded text");
    expect(linear.issues[0]?.description).not.toContain("Agent reply");
    expect((await store.getTicketState(ticket.id))?.copiedThreadIds).toEqual([
      "thread-1",
    ]);
  });

  it("adds team replies as comments when SYNC_AGENT_REPLIES is true", async () => {
    const deps = setup({ config: makeConfig({ syncAgentReplies: true }) });
    const ticket = makeTicket();
    const agentReply = thread({
      id: "thread-2",
      plainText: "Agent reply",
      author: { type: "AGENT" },
      createdTime: "2026-01-01T11:00:00.000Z",
    });
    deps.desk.tickets = [ticket];
    deps.desk.threadsByTicket.set(ticket.id, [thread(), agentReply]);
    deps.desk.fullContent.set(agentReply.id, agentReply);
    const linear = deps.linear as FakeLinear;

    await runSync(deps);

    expect(linear.issues).toHaveLength(1);
    expect(linear.comments).toHaveLength(1);
    expect(linear.comments[0]?.body).toContain("**Team**");
    expect(linear.comments[0]?.body).toContain("Agent reply");
  });

  it("caps retry backoff at one hour", () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(20)).toBe(60 * 60_000);
  });
});
