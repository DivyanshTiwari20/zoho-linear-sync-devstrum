import { DeskError } from "./desk";
import {
  formatComment,
  formatDescription,
  formatEmailText,
  formatTitle,
  senderLabel,
} from "./format";
import { threadCommentId, ticketIssueId } from "./ids";
import { LinearClientError } from "./linear";
import type {
  EnsureCommentInput,
  EnsureIssueInput,
  EnsureIssueResult,
  IssueSettings,
} from "./linear";
import { isAtOrAfterStart, mapPriority, routeTicket } from "./policy";
import type { IssueRoute } from "./policy";
import type {
  AppConfig,
  TicketState,
  ZohoAccount,
  ZohoThread,
  ZohoTicket,
} from "./types";

export const SCAN_OVERLAP_MS = 2 * 60_000;
export const FALLBACK_TRACKED_BATCH = 2;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export interface SyncDesk {
  searchTicketsModifiedBetween(start: Date, end: Date): Promise<ZohoTicket[]>;
  getAccount(accountId: string): Promise<ZohoAccount | null>;
  listThreads(ticketId: string): Promise<ZohoThread[]>;
  getThreadFullContent(ticketId: string, threadId: string): Promise<ZohoThread>;
}

export interface SyncLinear {
  resolveIssueSettings(route: IssueRoute): Promise<IssueSettings>;
  ensureIssue(input: EnsureIssueInput): Promise<EnsureIssueResult>;
  ensureComment(input: EnsureCommentInput): Promise<{ commentId: string; created: boolean }>;
}

export interface TicketQueueItem {
  ticket: ZohoTicket;
  enqueuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
}

export interface TrackedTicketSnapshot {
  ticketId: string;
  ticket: ZohoTicket;
}

export interface SyncStore {
  getLastScanAt(): Promise<number | null>;
  setLastScanAt(atMs: number): Promise<void>;
  getTicketState(ticketId: string): Promise<TicketState | null>;
  saveTicketState(
    ticketId: string,
    state: TicketState,
    ticket: ZohoTicket,
    open: boolean,
    nowMs: number,
  ): Promise<void>;
  enqueueTicket(ticket: ZohoTicket, nowMs: number): Promise<void>;
  listDueQueue(nowMs: number, limit: number): Promise<TicketQueueItem[]>;
  removeQueueItem(ticketId: string): Promise<void>;
  failQueueItem(
    ticketId: string,
    attempts: number,
    nextAttemptAt: number,
    errorType: string,
  ): Promise<void>;
  countQueue(): Promise<number>;
  listTrackedTicketsForCheck(limit: number): Promise<TrackedTicketSnapshot[]>;
  markTrackedTicketChecked(ticketId: string, nowMs: number): Promise<void>;
}

export interface SyncLogEvent {
  ticketNumber: string;
  action: "create_issue" | "sync_replies";
  projectId: string | null;
  assigneeId: string | null;
  priority: number;
}

export interface RunSyncDeps {
  config: AppConfig;
  desk: SyncDesk;
  linear: SyncLinear;
  store: SyncStore;
  now?: () => number;
  log?: (event: SyncLogEvent) => void;
}

export interface RunSyncResult {
  ok: boolean;
  dryRun: boolean;
  discovered: number;
  processed: number;
  failed: number;
  remaining: number;
  stoppedEarly: boolean;
  errorType: string | undefined;
}

export function backoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 6));
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent);
}

export function classifyError(error: unknown): string {
  if (error instanceof DeskError) {
    if (error.status !== undefined) {
      return `ZohoHttp${error.status}`;
    }
    return error.code === undefined ? "ZohoRequestFailed" : `Zoho${error.code}`;
  }
  if (error instanceof LinearClientError) {
    if (error.status !== undefined) {
      return `LinearHttp${error.status}`;
    }
    return error.code === undefined ? "LinearRequestFailed" : `Linear${error.code}`;
  }
  return "UnknownError";
}

export function isStopEarlyError(error: unknown): boolean {
  if (error instanceof DeskError) {
    return (
      error.status === 429 ||
      (error.status !== undefined && error.status >= 500) ||
      error.status === undefined
    );
  }
  if (error instanceof LinearClientError) {
    return (
      error.status === 429 ||
      (error.status !== undefined && error.status >= 500) ||
      (error.status === undefined && error.retryable)
    );
  }
  return false;
}

function isEmailChannel(value: string | undefined): boolean {
  return value?.trim().toUpperCase() === "EMAIL";
}

function isEligibleTicket(ticket: ZohoTicket, config: AppConfig): boolean {
  return isAtOrAfterStart(ticket.createdTime, config.syncStartAt) && isEmailChannel(ticket.channel);
}

function isEligibleThread(thread: ZohoThread, syncAgentReplies: boolean): boolean {
  if (!isEmailChannel(thread.channel)) {
    return false;
  }
  if (thread.status?.trim().toUpperCase() === "DRAFT") {
    return false;
  }
  if (thread.isPrivate === true || thread.visibility?.trim().toLowerCase() === "private") {
    return false;
  }
  if (thread.isForward === true) {
    return false;
  }
  const sender = senderLabel(thread.author?.type);
  if (sender === null) {
    return false;
  }
  if (sender === "Team" && !syncAgentReplies) {
    return false;
  }
  return true;
}

function sortThreadsOldestFirst(threads: ZohoThread[]): ZohoThread[] {
  return threads
    .map((thread, index) => ({ thread, index }))
    .sort((left, right) => {
      const leftTime = Date.parse(left.thread.createdTime ?? "");
      const rightTime = Date.parse(right.thread.createdTime ?? "");
      if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime !== rightTime) {
        return leftTime - rightTime;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.thread);
}

function changeToken(ticket: ZohoTicket): string {
  if (ticket.modifiedTime !== undefined && ticket.modifiedTime !== "") {
    return ticket.modifiedTime;
  }
  if (ticket.customerResponseTime !== undefined && ticket.customerResponseTime !== "") {
    return ticket.customerResponseTime;
  }
  if (ticket.threadCount !== undefined) {
    return `threads:${ticket.threadCount}`;
  }
  return "";
}

function isOpenTicket(ticket: ZohoTicket): boolean {
  const labels = [ticket.statusType, ticket.status]
    .map((value) => value?.trim().toLowerCase())
    .filter((value): value is string => value !== undefined && value !== "");
  return !labels.includes("closed") && !labels.includes("resolved");
}

function ticketNumber(ticket: ZohoTicket): string {
  return ticket.ticketNumber === undefined || ticket.ticketNumber.trim() === ""
    ? ticket.id
    : String(ticket.ticketNumber);
}

function threadText(full: ZohoThread, listed: ZohoThread): string {
  const plain = full.plainText?.trim() ? full.plainText : undefined;
  const raw = plain ?? full.content ?? listed.plainText ?? listed.content ?? "";
  const contentType =
    plain !== undefined ? "text/plain" : (full.contentType ?? listed.contentType);
  return formatEmailText(raw, contentType);
}

async function resolveAccountName(
  ticket: ZohoTicket,
  desk: SyncDesk,
  cache: Map<string, string | undefined>,
): Promise<string | undefined> {
  const direct = ticket.accountName?.trim();
  if (direct) {
    return direct;
  }
  const accountId = ticket.accountId?.trim();
  if (!accountId) {
    return undefined;
  }
  if (cache.has(accountId)) {
    return cache.get(accountId);
  }
  const account = await desk.getAccount(accountId);
  const name = account?.accountName?.trim() || undefined;
  cache.set(accountId, name);
  return name;
}

async function previewTicket(
  ticket: ZohoTicket,
  existingState: TicketState | null,
  deps: RunSyncDeps,
  accountCache: Map<string, string | undefined>,
): Promise<SyncLogEvent> {
  const accountName = await resolveAccountName(ticket, deps.desk, accountCache);
  const route = routeTicket(accountName, deps.config.clientMap, deps.config.linearTriageTeamId);
  const settings = await deps.linear.resolveIssueSettings(route);
  return {
    ticketNumber: ticketNumber(ticket),
    action: existingState === null ? "create_issue" : "sync_replies",
    projectId: settings.projectId,
    assigneeId: settings.assigneeId,
    priority: mapPriority(ticket.priority),
  };
}

export async function runSync(deps: RunSyncDeps): Promise<RunSyncResult> {
  const now = deps.now ?? (() => Date.now());
  const nowMs = now();
  const config = deps.config;

  if (nowMs < config.syncStartAt.getTime()) {
    return {
      ok: true,
      dryRun: config.dryRun,
      discovered: 0,
      processed: 0,
      failed: 0,
      remaining: 0,
      stoppedEarly: false,
      errorType: undefined,
    };
  }

  const lastScan = await deps.store.getLastScanAt();
  const scanStartMs =
    lastScan === null
      ? config.syncStartAt.getTime()
      : Math.max(config.syncStartAt.getTime(), lastScan - SCAN_OVERLAP_MS);
  const searchStartMs = Math.min(scanStartMs, nowMs);
  const found = await deps.desk.searchTicketsModifiedBetween(
    new Date(searchStartMs),
    new Date(nowMs),
  );
  const eligible = found.filter((ticket) => isEligibleTicket(ticket, config));

  if (config.dryRun) {
    const candidates: Array<{ ticket: ZohoTicket; state: TicketState | null }> = [];
    for (const ticket of eligible) {
      const state = await deps.store.getTicketState(ticket.id);
      if (state !== null && state.lastSeenChange === changeToken(ticket)) {
        continue;
      }
      candidates.push({ ticket, state });
    }
    const previewBatch = candidates.slice(0, config.maxTicketsPerRun);
    const accountCache = new Map<string, string | undefined>();
    let processed = 0;
    let failed = 0;
    let stoppedEarly = false;
    let errorType: string | undefined;
    for (const candidate of previewBatch) {
      try {
        const event = await previewTicket(
          candidate.ticket,
          candidate.state,
          deps,
          accountCache,
        );
        deps.log?.(event);
        processed += 1;
      } catch (error) {
        failed += 1;
        errorType = classifyError(error);
        if (isStopEarlyError(error)) {
          stoppedEarly = true;
          break;
        }
      }
    }
    return {
      ok: failed === 0 && !stoppedEarly,
      dryRun: true,
      discovered: eligible.length,
      processed,
      failed,
      remaining: Math.max(0, candidates.length - processed),
      stoppedEarly,
      errorType,
    };
  }

  for (const ticket of eligible) {
    const state = await deps.store.getTicketState(ticket.id);
    if (state !== null && state.lastSeenChange === changeToken(ticket)) {
      continue;
    }
    await deps.store.enqueueTicket(ticket, nowMs);
  }

  const tracked = await deps.store.listTrackedTicketsForCheck(FALLBACK_TRACKED_BATCH);
  for (const snapshot of tracked) {
    if (isEligibleTicket(snapshot.ticket, config)) {
      await deps.store.enqueueTicket(snapshot.ticket, nowMs);
    }
    await deps.store.markTrackedTicketChecked(snapshot.ticketId, nowMs);
  }

  await deps.store.setLastScanAt(nowMs);

  const due = await deps.store.listDueQueue(nowMs, config.maxTicketsPerRun);
  const accountCache = new Map<string, string | undefined>();
  let processed = 0;
  let failed = 0;
  let stoppedEarly = false;
  let lastErrorType: string | undefined;

  for (const item of due) {
    try {
      await processQueuedTicket(item.ticket, deps, accountCache);
      await deps.store.removeQueueItem(item.ticket.id);
      processed += 1;
    } catch (error) {
      failed += 1;
      const errorType = classifyError(error);
      lastErrorType = errorType;
      const attempts = item.attempts + 1;
      const nextAttemptAt = now() + backoffMs(attempts);
      await deps.store.failQueueItem(item.ticket.id, attempts, nextAttemptAt, errorType);
      if (isStopEarlyError(error)) {
        stoppedEarly = true;
        break;
      }
    }
  }

  const remaining = await deps.store.countQueue();
  return {
    ok: failed === 0 && !stoppedEarly,
    dryRun: false,
    discovered: eligible.length,
    processed,
    failed,
    remaining,
    stoppedEarly,
    errorType: lastErrorType,
  };
}

async function processQueuedTicket(
  ticket: ZohoTicket,
  deps: RunSyncDeps,
  accountCache: Map<string, string | undefined>,
): Promise<void> {
  const config = deps.config;
  const now = deps.now ?? (() => Date.now());
  let state = await deps.store.getTicketState(ticket.id);
  let eligibleThreads: ZohoThread[];
  let firstThread: ZohoThread | null;

  if (state === null) {
    const accountName = await resolveAccountName(ticket, deps.desk, accountCache);
    const route = routeTicket(accountName, config.clientMap, config.linearTriageTeamId);
    const settings = await deps.linear.resolveIssueSettings(route);
    const threads = sortThreadsOldestFirst(await deps.desk.listThreads(ticket.id));
    eligibleThreads = threads.filter((thread) =>
      isEligibleThread(thread, config.syncAgentReplies),
    );
    firstThread = eligibleThreads[0] ?? null;

    let firstText = "";
    let firstAttachments = 0;
    if (firstThread !== null) {
      const full = await deps.desk.getThreadFullContent(ticket.id, firstThread.id);
      firstText = threadText(full, firstThread);
      firstAttachments = full.attachmentCount ?? firstThread.attachmentCount ?? 0;
    }

    const ticketUrl = ticket.webUrl?.trim();
    if (!ticketUrl) {
      throw new Error("Ticket web URL is missing");
    }

    const issueId = await ticketIssueId(config.zohoOrgId, ticket.id);
    const ensured = await deps.linear.ensureIssue({
      id: issueId,
      ticketUrl,
      title: formatTitle(ticket.ticketNumber, ticket.subject),
      description: formatDescription({
        clientName: accountName ?? "",
        ticketNumber: ticketNumber(ticket),
        ticketUrl,
        firstEmailText: firstText,
        attachmentCount: firstAttachments,
      }),
      priority: mapPriority(ticket.priority),
      settings,
    });
    const copied = firstThread === null ? [] : [firstThread.id];
    state = {
      issueId: ensured.issueId,
      copiedThreadIds: copied,
      lastSeenChange: "",
    };
    await deps.store.saveTicketState(ticket.id, state, ticket, isOpenTicket(ticket), now());
  } else {
    const threads = sortThreadsOldestFirst(await deps.desk.listThreads(ticket.id));
    eligibleThreads = threads.filter((thread) =>
      isEligibleThread(thread, config.syncAgentReplies),
    );
    firstThread = eligibleThreads[0] ?? null;
    if (firstThread !== null && !state.copiedThreadIds.includes(firstThread.id)) {
      state = {
        ...state,
        copiedThreadIds: [...state.copiedThreadIds, firstThread.id],
      };
      await deps.store.saveTicketState(ticket.id, state, ticket, isOpenTicket(ticket), now());
    }
  }

  const copied = new Set(state.copiedThreadIds);
  for (const thread of eligibleThreads) {
    if (copied.has(thread.id)) {
      continue;
    }
    const full = await deps.desk.getThreadFullContent(ticket.id, thread.id);
    const sender = senderLabel(thread.author?.type ?? full.author?.type);
    if (sender === null) {
      continue;
    }
    if (sender === "Team" && !config.syncAgentReplies) {
      continue;
    }
    const commentId = await threadCommentId(config.zohoOrgId, thread.id);
    await deps.linear.ensureComment({
      id: commentId,
      issueId: state.issueId,
      body: formatComment({
        sender,
        time: full.createdTime ?? thread.createdTime ?? "",
        body: threadText(full, thread),
        attachmentCount: full.attachmentCount ?? thread.attachmentCount ?? 0,
      }),
    });
    copied.add(thread.id);
    state = {
      ...state,
      copiedThreadIds: [...state.copiedThreadIds, thread.id],
    };
    await deps.store.saveTicketState(ticket.id, state, ticket, isOpenTicket(ticket), now());
  }

  const finalState: TicketState = {
    ...state,
    lastSeenChange: changeToken(ticket),
  };
  await deps.store.saveTicketState(ticket.id, finalState, ticket, isOpenTicket(ticket), now());
}
