import type { ZohoAccount, ZohoAuthor, ZohoThread, ZohoTicket } from "./types";

const TOKEN_EXPIRY_SKEW_MS = 60_000;
const SEARCH_PAGE_SIZE = 100;
const SEARCH_MAX_FROM = 999;
const THREAD_PAGE_SIZE = 200;
const MAX_THREAD_PAGES = 100;
const MAX_SPLIT_DEPTH = 12;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface DeskConfig {
  zohoClientId: string;
  zohoClientSecret: string;
  zohoRefreshToken: string;
  zohoOrgId: string;
  zohoAccountsUrl: string;
  zohoApiUrl: string;
}

export interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export interface TokenCache {
  getToken(): Promise<CachedToken | null>;
  setToken(token: CachedToken | null): Promise<void>;
}

export interface DeskClientOptions {
  fetch?: FetchLike;
  now?: () => number;
}

export class DeskError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(message: string, details: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "DeskError";
    this.status = details.status;
    this.code = details.code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  const text = stringField(value)?.trim();
  return text ? text : undefined;
}

function booleanField(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function idField(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function safeHttpUrl(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  if (!text) {
    return undefined;
  }
  try {
    const parsed = new URL(text);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? text : undefined;
  } catch {
    return undefined;
  }
}

function safeCode(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text && /^[A-Za-z0-9_.-]+$/.test(text) ? text : undefined;
}

function errorCodeFrom(data: unknown): string | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  return safeCode(data.errorCode) ?? safeCode(data.error);
}

function apiError(status: number, data: unknown): DeskError {
  const code = errorCodeFrom(data);
  const message =
    code === undefined
      ? `Zoho request failed with status ${status}`
      : `Zoho request failed with status ${status} (${code})`;
  return new DeskError(message, { status, code });
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function mapLastThread(value: unknown): ZohoTicket["lastThread"] {
  if (!isRecord(value)) {
    return undefined;
  }
  return {
    channel: stringField(value.channel),
    isDraft: booleanField(value.isDraft),
    isForward: booleanField(value.isForward),
    direction: stringField(value.direction),
  };
}

function mapTicket(value: unknown): ZohoTicket | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = idField(value.id);
  if (!id) {
    return null;
  }
  const contact = isRecord(value.contact) ? value.contact : undefined;
  const contactAccount =
    contact && isRecord(contact.account) ? contact.account : undefined;
  const directAccount = isRecord(value.account) ? value.account : undefined;
  const accountName =
    nonEmptyString(value.accountName) ??
    nonEmptyString(contactAccount?.accountName) ??
    nonEmptyString(directAccount?.accountName);

  return {
    id,
    ticketNumber: idField(value.ticketNumber),
    subject: stringField(value.subject),
    priority: stringField(value.priority),
    createdTime: stringField(value.createdTime),
    modifiedTime: stringField(value.modifiedTime),
    threadCount: numberField(value.threadCount),
    customerResponseTime: stringField(value.customerResponseTime),
    status: stringField(value.status),
    statusType: stringField(value.statusType),
    channel: stringField(value.channel),
    email: stringField(value.email),
    webUrl: safeHttpUrl(value.webUrl),
    accountId: idField(value.accountId),
    accountName,
    lastThread: mapLastThread(value.lastThread),
  };
}

function mapThreadAuthor(value: unknown): ZohoAuthor | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  return { type: nonEmptyString(value.type)?.toUpperCase() };
}

function mapThread(value: unknown): ZohoThread | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = idField(value.id);
  if (!id) {
    return null;
  }
  const attachmentIdsRaw = Array.isArray(value.attachmentIds)
    ? value.attachmentIds
        .map((entry) => idField(entry))
        .filter((entry): entry is string => entry !== undefined)
    : undefined;
  const attachmentsCount = Array.isArray(value.attachments) ? value.attachments.length : undefined;
  const attachmentCount =
    numberField(value.attachmentCount) ?? attachmentsCount ?? attachmentIdsRaw?.length;

  return {
    id,
    channel: nonEmptyString(value.channel)?.toUpperCase(),
    status: nonEmptyString(value.status)?.toUpperCase(),
    direction: stringField(value.direction),
    contentType: stringField(value.contentType),
    content: stringField(value.content),
    plainText: stringField(value.plainText),
    isForward: booleanField(value.isForward),
    isPrivate: booleanField(value.isPrivate),
    visibility: nonEmptyString(value.visibility)?.toLowerCase(),
    isDescriptionThread: booleanField(value.isDescriptionThread),
    attachmentIds: attachmentIdsRaw,
    attachmentCount,
    createdTime: stringField(value.createdTime),
    author: mapThreadAuthor(value.author),
  };
}

export class DeskClient {
  private readonly config: DeskConfig;
  private readonly cache: TokenCache;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(config: DeskConfig, cache: TokenCache, options: DeskClientOptions = {}) {
    this.config = config;
    this.cache = cache;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
  }

  async getAccount(accountId: string): Promise<ZohoAccount | null> {
    const id = accountId.trim();
    if (id === "") {
      throw new DeskError("Zoho account ID is missing");
    }
    let payload: unknown;
    try {
      payload = await this.authorizedGet(`/accounts/${encodeURIComponent(id)}`);
    } catch (error) {
      if (error instanceof DeskError && error.status === 404) {
        return null;
      }
      throw error;
    }
    if (payload === null) {
      return null;
    }
    if (!isRecord(payload)) {
      throw new DeskError("Unexpected Zoho account response");
    }
    const responseId = idField(payload.id);
    const accountName = nonEmptyString(payload.accountName);
    if (!responseId && !accountName) {
      throw new DeskError("Unexpected Zoho account response");
    }
    return {
      id: responseId ?? id,
      accountName,
    };
  }

  async listThreads(ticketId: string): Promise<ZohoThread[]> {
    const id = ticketId.trim();
    if (id === "") {
      throw new DeskError("Zoho ticket ID is missing");
    }
    const threads: ZohoThread[] = [];
    for (let page = 0; page < MAX_THREAD_PAGES; page += 1) {
      const payload = await this.authorizedGet(
        `/tickets/${encodeURIComponent(id)}/threads`,
        {
          from: String(page * THREAD_PAGE_SIZE),
          limit: String(THREAD_PAGE_SIZE),
          sortBy: "sendDateTime",
        },
      );
      if (payload === null) {
        return threads;
      }
      if (!isRecord(payload)) {
        throw new DeskError("Unexpected Zoho thread list response");
      }
      const rawThreads = payload.data;
      if (rawThreads === null || rawThreads === undefined) {
        return threads;
      }
      if (!Array.isArray(rawThreads)) {
        throw new DeskError("Unexpected Zoho thread list response");
      }
      for (const rawThread of rawThreads) {
        const thread = mapThread(rawThread);
        if (thread) {
          threads.push(thread);
        }
      }
      if (rawThreads.length < THREAD_PAGE_SIZE) {
        return threads;
      }
    }
    throw new DeskError("Zoho thread list exceeded the safe page limit");
  }

  async getThreadFullContent(ticketId: string, threadId: string): Promise<ZohoThread> {
    const ticket = ticketId.trim();
    const thread = threadId.trim();
    if (ticket === "" || thread === "") {
      throw new DeskError("Zoho ticket or thread ID is missing");
    }
    const payload = await this.authorizedGet(
      `/tickets/${encodeURIComponent(ticket)}/threads/${encodeURIComponent(thread)}/fullContent`,
    );
    if (!isRecord(payload)) {
      throw new DeskError("Unexpected Zoho thread response");
    }
    const mapped = mapThread(payload);
    if (!mapped) {
      throw new DeskError("Zoho thread response is missing an id");
    }
    return mapped;
  }

  async searchTicketsModifiedBetween(start: Date, end: Date): Promise<ZohoTicket[]> {
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      start.getTime() > end.getTime()
    ) {
      throw new DeskError("Invalid Zoho ticket search time range");
    }
    return this.searchTicketsRange(start, end, 0);
  }

  private async searchTicketsRange(
    start: Date,
    end: Date,
    depth: number,
  ): Promise<ZohoTicket[]> {
    const result = await this.fetchTicketsRange(start, end);
    if (!result.truncated) {
      return result.tickets;
    }
    const startMs = start.getTime();
    const endMs = end.getTime();
    if (endMs <= startMs || depth >= MAX_SPLIT_DEPTH) {
      throw new DeskError("Zoho ticket search range exceeded the safe result limit");
    }
    const mid = Math.floor((startMs + endMs) / 2);
    const first = await this.searchTicketsRange(new Date(startMs), new Date(mid), depth + 1);
    const second = await this.searchTicketsRange(new Date(mid + 1), new Date(endMs), depth + 1);
    const unique = new Map<string, ZohoTicket>();
    for (const ticket of first) {
      unique.set(ticket.id, ticket);
    }
    for (const ticket of second) {
      unique.set(ticket.id, ticket);
    }
    return [...unique.values()];
  }

  private async fetchTicketsRange(
    start: Date,
    end: Date,
  ): Promise<{ tickets: ZohoTicket[]; truncated: boolean }> {
    const tickets: ZohoTicket[] = [];
    let from = 0;
    while (from <= SEARCH_MAX_FROM) {
      const page = await this.fetchTicketsPage(start, end, from);
      tickets.push(...page.tickets);
      if (page.rawCount < SEARCH_PAGE_SIZE) {
        return { tickets, truncated: false };
      }
      from += SEARCH_PAGE_SIZE;
    }
    return { tickets, truncated: true };
  }

  private async fetchTicketsPage(
    start: Date,
    end: Date,
    from: number,
  ): Promise<{ tickets: ZohoTicket[]; rawCount: number }> {
    const payload = await this.authorizedGet("/tickets/search", {
      from: String(from),
      limit: String(SEARCH_PAGE_SIZE),
      sortBy: "modifiedTime",
      modifiedTimeRange: `${start.toISOString()},${end.toISOString()}`,
    });
    if (payload === null) {
      return { tickets: [], rawCount: 0 };
    }
    if (!isRecord(payload)) {
      throw new DeskError("Unexpected Zoho ticket search response");
    }
    const rawTickets = payload.data;
    if (rawTickets === null || rawTickets === undefined) {
      return { tickets: [], rawCount: 0 };
    }
    if (!Array.isArray(rawTickets)) {
      throw new DeskError("Unexpected Zoho ticket search response");
    }
    const tickets: ZohoTicket[] = [];
    for (const rawTicket of rawTickets) {
      const ticket = mapTicket(rawTicket);
      if (ticket) {
        tickets.push(ticket);
      }
    }
    return { tickets, rawCount: rawTickets.length };
  }

  private async getAccessToken(): Promise<string> {
    const cached = await this.cache.getToken();
    if (cached && cached.expiresAt > this.now() + TOKEN_EXPIRY_SKEW_MS) {
      return cached.accessToken;
    }
    return (await this.refreshAccessToken()).accessToken;
  }

  private async refreshAccessToken(): Promise<CachedToken> {
    const body = new URLSearchParams({
      refresh_token: this.config.zohoRefreshToken,
      client_id: this.config.zohoClientId,
      client_secret: this.config.zohoClientSecret,
      grant_type: "refresh_token",
    });
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.zohoAccountsUrl}/oauth/v2/token`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });
    } catch {
      await this.cache.setToken(null);
      throw new DeskError("Zoho token request failed");
    }
    const payload = await readJsonBody(response);
    if (!response.ok) {
      await this.cache.setToken(null);
      throw apiError(response.status, payload);
    }
    if (!isRecord(payload)) {
      await this.cache.setToken(null);
      throw new DeskError("Unexpected Zoho token response", { status: response.status });
    }
    if (typeof payload.error === "string" && payload.error.trim() !== "") {
      await this.cache.setToken(null);
      throw apiError(response.status, payload);
    }
    const accessToken = nonEmptyString(payload.access_token);
    const expiresIn = numberField(payload.expires_in);
    if (!accessToken || expiresIn === undefined || expiresIn <= 0) {
      await this.cache.setToken(null);
      throw new DeskError("Zoho token response is missing an access token or expiry", {
        status: response.status,
      });
    }
    const token: CachedToken = {
      accessToken,
      expiresAt: this.now() + expiresIn * 1000,
    };
    await this.cache.setToken(token);
    return token;
  }

  private async authorizedGet(
    path: string,
    params?: Record<string, string>,
    allowRetry = true,
  ): Promise<unknown> {
    const url = new URL(`${this.config.zohoApiUrl}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }
    const token = await this.getAccessToken();
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Zoho-oauthtoken ${token}`,
          orgId: this.config.zohoOrgId,
        },
      });
    } catch {
      throw new DeskError("Zoho request failed");
    }
    if (response.status === 401 && allowRetry) {
      await this.cache.setToken(null);
      return this.authorizedGet(path, params, false);
    }
    const payload = await readJsonBody(response);
    if (!response.ok) {
      throw apiError(response.status, payload);
    }
    return payload;
  }
}
