import type { FailureState } from "../src/alert";
import type {
  EnsureCommentInput,
  EnsureIssueInput,
  EnsureIssueResult,
  IssueSettings,
} from "../src/linear";
import type { IssueRoute } from "../src/policy";
import type {
  SyncDesk,
  SyncLinear,
  SyncLogEvent,
  SyncStore,
  TicketQueueItem,
  TrackedTicketSnapshot,
} from "../src/sync";
import type {
  AppConfig,
  TicketState,
  ZohoAccount,
  ZohoThread,
  ZohoTicket,
} from "../src/types";

export function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    zohoClientId: "fake-client-id",
    zohoClientSecret: "fake-client-secret",
    zohoRefreshToken: "fake-refresh-token",
    zohoOrgId: "fake-org-id",
    zohoAccountsUrl: "https://accounts.zoho.in",
    zohoApiUrl: "https://desk.zoho.in/api/v1",
    linearApiKey: "fake-linear-key",
    linearTriageTeamId: "team-triage",
    clientMap: new Map([["Known Client", { teamId: "team-known", projectId: "project-known" }]]),
    syncStartAt: new Date("2026-01-01T00:00:00.000Z"),
    dryRun: false,
    syncAgentReplies: false,
    maxTicketsPerRun: 5,
    alertWebhookUrl: undefined,
    ...overrides,
  };
}

export function makeTicket(overrides: Partial<ZohoTicket> = {}): ZohoTicket {
  return {
    id: "ticket-1",
    ticketNumber: "1001",
    subject: "Need help",
    priority: "High",
    createdTime: "2026-01-01T10:00:00.000Z",
    modifiedTime: "2026-01-01T10:00:00.000Z",
    threadCount: 1,
    status: "Open",
    statusType: "Open",
    channel: "EMAIL",
    webUrl: "https://desk.example.test/tickets/1001",
    accountName: "Known Client",
    ...overrides,
  };
}

export class FakeDesk implements SyncDesk {
  tickets: ZohoTicket[] = [];
  accounts = new Map<string, ZohoAccount>();
  threadsByTicket = new Map<string, ZohoThread[]>();
  fullContent = new Map<string, ZohoThread>();
  searchRanges: Array<{ startMs: number; endMs: number }> = [];
  listThreadsCalls: string[] = [];
  getAccountCalls: string[] = [];
  fullContentCalls: string[] = [];

  async searchTicketsModifiedBetween(start: Date, end: Date): Promise<ZohoTicket[]> {
    this.searchRanges.push({ startMs: start.getTime(), endMs: end.getTime() });
    return this.tickets;
  }

  async getAccount(accountId: string): Promise<ZohoAccount | null> {
    this.getAccountCalls.push(accountId);
    return this.accounts.get(accountId) ?? null;
  }

  async listThreads(ticketId: string): Promise<ZohoThread[]> {
    this.listThreadsCalls.push(ticketId);
    return this.threadsByTicket.get(ticketId) ?? [];
  }

  async getThreadFullContent(ticketId: string, threadId: string): Promise<ZohoThread> {
    this.fullContentCalls.push(threadId);
    const full = this.fullContent.get(threadId);
    if (full !== undefined) {
      return full;
    }
    const listed = (this.threadsByTicket.get(ticketId) ?? []).find(
      (thread) => thread.id === threadId,
    );
    return listed ?? { id: threadId };
  }
}

export class FakeLinear implements SyncLinear {
  routes: IssueRoute[] = [];
  issues: EnsureIssueInput[] = [];
  comments: EnsureCommentInput[] = [];
  issueError: unknown = undefined;
  commentError: unknown = undefined;

  async resolveIssueSettings(route: IssueRoute): Promise<IssueSettings> {
    this.routes.push(route);
    const known = route.projectId !== null;
    return {
      teamId: route.teamId,
      projectId: route.projectId,
      assigneeId: known ? "lead-1" : null,
      stateId: known ? null : "state-triage",
    };
  }

  async ensureIssue(input: EnsureIssueInput): Promise<EnsureIssueResult> {
    if (this.issueError !== undefined) {
      throw this.issueError;
    }
    this.issues.push(input);
    return { issueId: input.id, created: true };
  }

  async ensureComment(input: EnsureCommentInput): Promise<{ commentId: string; created: boolean }> {
    if (this.commentError !== undefined) {
      throw this.commentError;
    }
    this.comments.push(input);
    return { commentId: input.id, created: true };
  }
}

type StoredState = {
  state: TicketState;
  ticket: ZohoTicket;
  open: boolean;
  checkedAt: number;
};

export class MemoryStore implements SyncStore {
  lastScanAt: number | null = null;
  states = new Map<string, StoredState>();
  queue = new Map<string, TicketQueueItem>();
  enqueued: ZohoTicket[] = [];
  writes: string[] = [];

  async getLastScanAt(): Promise<number | null> {
    return this.lastScanAt;
  }

  async setLastScanAt(atMs: number): Promise<void> {
    this.writes.push("setLastScanAt");
    this.lastScanAt = atMs;
  }

  async getTicketState(ticketId: string): Promise<TicketState | null> {
    const entry = this.states.get(ticketId);
    if (entry === undefined) {
      return null;
    }
    return {
      issueId: entry.state.issueId,
      copiedThreadIds: [...entry.state.copiedThreadIds],
      lastSeenChange: entry.state.lastSeenChange,
    };
  }

  async saveTicketState(
    ticketId: string,
    state: TicketState,
    ticket: ZohoTicket,
    open: boolean,
    nowMs: number,
  ): Promise<void> {
    this.writes.push("saveTicketState");
    const existing = this.states.get(ticketId);
    this.states.set(ticketId, {
      state: {
        issueId: state.issueId,
        copiedThreadIds: [...state.copiedThreadIds],
        lastSeenChange: state.lastSeenChange,
      },
      ticket,
      open,
      checkedAt: existing?.checkedAt ?? 0,
    });
    void nowMs;
  }

  seedState(ticketId: string, state: TicketState, ticket: ZohoTicket): void {
    this.states.set(ticketId, {
      state: {
        issueId: state.issueId,
        copiedThreadIds: [...state.copiedThreadIds],
        lastSeenChange: state.lastSeenChange,
      },
      ticket,
      open: true,
      checkedAt: 0,
    });
  }

  async enqueueTicket(ticket: ZohoTicket, nowMs: number): Promise<void> {
    this.writes.push("enqueueTicket");
    this.enqueued.push(ticket);
    const existing = this.queue.get(ticket.id);
    if (existing !== undefined) {
      existing.ticket = ticket;
      return;
    }
    this.queue.set(ticket.id, {
      ticket,
      enqueuedAt: nowMs,
      attempts: 0,
      nextAttemptAt: nowMs,
      lastError: null,
    });
  }

  async listDueQueue(nowMs: number, limit: number): Promise<TicketQueueItem[]> {
    return [...this.queue.values()]
      .filter((item) => item.nextAttemptAt <= nowMs)
      .sort((left, right) => {
        if (left.enqueuedAt !== right.enqueuedAt) {
          return left.enqueuedAt - right.enqueuedAt;
        }
        return left.ticket.id.localeCompare(right.ticket.id);
      })
      .slice(0, limit);
  }

  async removeQueueItem(ticketId: string): Promise<void> {
    this.writes.push("removeQueueItem");
    this.queue.delete(ticketId);
  }

  async failQueueItem(
    ticketId: string,
    attempts: number,
    nextAttemptAt: number,
    errorType: string,
  ): Promise<void> {
    this.writes.push("failQueueItem");
    const item = this.queue.get(ticketId);
    if (item !== undefined) {
      item.attempts = attempts;
      item.nextAttemptAt = nextAttemptAt;
      item.lastError = errorType;
    }
  }

  async countQueue(): Promise<number> {
    return this.queue.size;
  }

  async listTrackedTicketsForCheck(limit: number): Promise<TrackedTicketSnapshot[]> {
    return [...this.states.entries()]
      .filter(([, entry]) => entry.open)
      .sort((left, right) => {
        if (left[1].checkedAt !== right[1].checkedAt) {
          return left[1].checkedAt - right[1].checkedAt;
        }
        return left[0].localeCompare(right[0]);
      })
      .slice(0, limit)
      .map(([ticketId, entry]) => ({ ticketId, ticket: entry.ticket }));
  }

  async markTrackedTicketChecked(ticketId: string, nowMs: number): Promise<void> {
    this.writes.push("markTrackedTicketChecked");
    const entry = this.states.get(ticketId);
    if (entry !== undefined) {
      entry.checkedAt = nowMs;
    }
  }
}

export class FakeFailureTracker {
  count = 0;
  alerted = false;
  recordedErrorTypes: string[] = [];
  resetCalls = 0;
  markAlertedCalls = 0;

  async recordFailure(errorType: string): Promise<FailureState> {
    this.recordedErrorTypes.push(errorType);
    this.count += 1;
    return { count: this.count, alerted: this.alerted };
  }

  async markAlerted(): Promise<void> {
    this.markAlertedCalls += 1;
    this.alerted = true;
  }

  async resetFailures(): Promise<void> {
    this.resetCalls += 1;
    this.count = 0;
    this.alerted = false;
  }
}

export function thread(overrides: Partial<ZohoThread> = {}): ZohoThread {
  return {
    id: "thread-1",
    channel: "EMAIL",
    status: "SUCCESS",
    direction: "in",
    contentType: "text/plain",
    plainText: "Original client email",
    createdTime: "2026-01-01T10:00:00.000Z",
    author: { type: "END_USER" },
    attachmentCount: 0,
    ...overrides,
  };
}

export function collectLogs(): { events: SyncLogEvent[]; log: (event: SyncLogEvent) => void } {
  const events: SyncLogEvent[] = [];
  return { events, log: (event) => events.push(event) };
}
