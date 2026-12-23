import { describe, expect, it } from "vitest";
import {
  DeskClient,
  DeskError,
  type CachedToken,
  type DeskConfig,
  type FetchLike,
  type TokenCache,
} from "../src/desk";

const config: DeskConfig = {
  zohoClientId: "fake-client-id",
  zohoClientSecret: "fake-client-secret",
  zohoRefreshToken: "fake-refresh-token",
  zohoOrgId: "fake-org",
  zohoAccountsUrl: "https://accounts.example.test",
  zohoApiUrl: "https://desk.example.test/api/v1",
};

class MemoryTokenCache implements TokenCache {
  token: CachedToken | null = null;

  async getToken(): Promise<CachedToken | null> {
    return this.token;
  }

  async setToken(token: CachedToken | null): Promise<void> {
    this.token = token;
  }
}

function cacheWith(accessToken = "cached-token"): MemoryTokenCache {
  const cache = new MemoryTokenCache();
  cache.token = { accessToken, expiresAt: 10_000_000 };
  return cache;
}

interface RecordedCall {
  url: URL;
  init: RequestInit | undefined;
}

function makeFetch(
  handler: (url: URL, init: RequestInit | undefined) => Promise<Response> | Response,
): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    fetch: async (input, init) => {
      const url = new URL(input);
      calls.push({ url, init });
      return handler(url, init);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ticket(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(id),
    ticketNumber: id,
    subject: `Subject ${id}`,
    priority: "High",
    createdTime: "2026-01-01T00:00:00.000Z",
    modifiedTime: "2026-01-01T01:00:00.000Z",
    threadCount: "2",
    customerResponseTime: "2026-01-01T00:30:00.000Z",
    status: "Open",
    statusType: "Open",
    channel: "Email",
    webUrl: `https://desk.example.test/agent/ticket/${id}`,
    accountId: "acc-1",
    contact: { account: { accountName: "Example Client" } },
    lastThread: { channel: "EMAIL", isDraft: false, isForward: false, direction: "in" },
    ...overrides,
  };
}

function thread(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(id),
    channel: "EMAIL",
    status: "SUCCESS",
    direction: "in",
    contentType: "text/html",
    content: "<p>Hello</p>",
    isForward: false,
    visibility: "public",
    isDescriptionThread: false,
    attachmentCount: "2",
    attachments: [{ id: "a" }, { id: "b" }],
    createdTime: "2026-01-01T00:00:00.000Z",
    author: { type: "END_USER", email: "private@example.test", name: "Private Name" },
    ...overrides,
  };
}

function authHeader(init: RequestInit | undefined): string | null {
  return new Headers(init?.headers).get("Authorization");
}

describe("DeskClient authentication", () => {
  it("refreshes a token with a form body, caches it, and sends the required headers", async () => {
    const cache = new MemoryTokenCache();
    const now = 1_000_000;
    const fake = makeFetch((url) => {
      if (url.pathname === "/oauth/v2/token") {
        return jsonResponse({
          access_token: "token-1",
          expires_in: 3600,
          token_type: "Bearer",
          api_domain: "https://desk.example.test",
        });
      }
      if (url.pathname === "/api/v1/accounts/acc-1") {
        return jsonResponse({ id: "acc-1", accountName: "Example Client" });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => now });

    await expect(desk.getAccount("acc-1")).resolves.toEqual({
      id: "acc-1",
      accountName: "Example Client",
    });

    expect(cache.token).toEqual({ accessToken: "token-1", expiresAt: now + 3_600_000 });
    expect(fake.calls).toHaveLength(2);

    const tokenCall = fake.calls[0];
    expect(tokenCall?.url.href).toBe("https://accounts.example.test/oauth/v2/token");
    expect(tokenCall?.init?.method).toBe("POST");
    const tokenHeaders = new Headers(tokenCall?.init?.headers);
    expect(tokenHeaders.get("Content-Type")).toContain("application/x-www-form-urlencoded");
    const tokenBody = new URLSearchParams(String(tokenCall?.init?.body));
    expect(tokenBody.get("grant_type")).toBe("refresh_token");
    expect(tokenBody.get("client_id")).toBe("fake-client-id");
    expect(tokenBody.get("client_secret")).toBe("fake-client-secret");
    expect(tokenBody.get("refresh_token")).toBe("fake-refresh-token");

    const apiCall = fake.calls[1];
    expect(apiCall?.url.href).toBe("https://desk.example.test/api/v1/accounts/acc-1");
    expect(authHeader(apiCall?.init)).toBe("Zoho-oauthtoken token-1");
    expect(new Headers(apiCall?.init?.headers).get("orgId")).toBe("fake-org");
  });

  it("reuses a cached token until the expiry skew window and then refreshes", async () => {
    let now = 1_000_000;
    const cache = new MemoryTokenCache();
    cache.token = { accessToken: "cached", expiresAt: now + 61_000 };
    const fake = makeFetch((url) => {
      if (url.pathname === "/oauth/v2/token") {
        return jsonResponse({ access_token: "fresh", expires_in: 3600 });
      }
      if (url.pathname.startsWith("/api/v1/accounts/")) {
        return jsonResponse({ id: "acc-1", accountName: "Example Client" });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => now });

    await desk.getAccount("acc-1");
    expect(authHeader(fake.calls[0]?.init)).toBe("Zoho-oauthtoken cached");
    expect(fake.calls.filter((call) => call.url.pathname === "/oauth/v2/token")).toHaveLength(0);

    now += 1_001;
    await desk.getAccount("acc-1");
    const tokenCalls = fake.calls.filter((call) => call.url.pathname === "/oauth/v2/token");
    expect(tokenCalls).toHaveLength(1);
    expect(authHeader(fake.calls[2]?.init)).toBe("Zoho-oauthtoken fresh");
  });

  it("refreshes once and retries once after a 401", async () => {
    const cache = cacheWith("stale");
    let apiCalls = 0;
    const fake = makeFetch((url, init) => {
      if (url.pathname === "/oauth/v2/token") {
        return jsonResponse({ access_token: "fresh", expires_in: 3600 });
      }
      if (url.pathname === "/api/v1/accounts/acc-1") {
        apiCalls += 1;
        if (authHeader(init) === "Zoho-oauthtoken stale") {
          return jsonResponse({ errorCode: "INVALID_OAUTHTOKEN" }, 401);
        }
        return jsonResponse({ id: "acc-1", accountName: "Example Client" });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getAccount("acc-1")).resolves.toEqual({
      id: "acc-1",
      accountName: "Example Client",
    });
    expect(apiCalls).toBe(2);
    expect(fake.calls.filter((call) => call.url.pathname === "/oauth/v2/token")).toHaveLength(1);
    expect(cache.token?.accessToken).toBe("fresh");
  });

  it("stops after the retry also returns 401", async () => {
    const cache = cacheWith("stale");
    let apiCalls = 0;
    const fake = makeFetch((url) => {
      if (url.pathname === "/oauth/v2/token") {
        return jsonResponse({ access_token: "fresh", expires_in: 3600 });
      }
      if (url.pathname === "/api/v1/accounts/acc-1") {
        apiCalls += 1;
        return jsonResponse({ errorCode: "INVALID_OAUTHTOKEN" }, 401);
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getAccount("acc-1")).rejects.toMatchObject({
      name: "DeskError",
      status: 401,
      code: "INVALID_OAUTHTOKEN",
    });
    expect(apiCalls).toBe(2);
    expect(fake.calls.filter((call) => call.url.pathname === "/oauth/v2/token")).toHaveLength(1);
  });

  it("reports token errors with codes only and clears the cache", async () => {
    const cache = new MemoryTokenCache();
    const fake = makeFetch(() => jsonResponse({ error: "invalid_code", message: "private" }, 400));
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    let failure: unknown;
    try {
      await desk.getAccount("acc-1");
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(DeskError);
    expect(failure).toMatchObject({ status: 400, code: "invalid_code" });
    expect(String(failure)).toContain("invalid_code");
    expect(String(failure)).not.toContain("fake-client-secret");
    expect(String(failure)).not.toContain("fake-refresh-token");
    expect(cache.token).toBeNull();
  });

  it("rejects a token response missing expiry without caching", async () => {
    const cache = new MemoryTokenCache();
    const fake = makeFetch(() => jsonResponse({ access_token: "token-1" }));
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getAccount("acc-1")).rejects.toThrow(
      /missing an access token or expiry/,
    );
    expect(cache.token).toBeNull();
  });

  it.each([429, 500])("surfaces status %i without response body text", async (status) => {
    const cache = cacheWith();
    const fake = makeFetch((url) => {
      if (url.pathname === "/api/v1/accounts/acc-1") {
        return jsonResponse(
          { errorCode: "SERVICE_ERROR", message: "sensitive upstream detail" },
          status,
        );
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    let failure: unknown;
    try {
      await desk.getAccount("acc-1");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(DeskError);
    expect(failure).toMatchObject({ status, code: "SERVICE_ERROR" });
    expect(String(failure)).not.toContain("sensitive upstream detail");
  });
});

describe("DeskClient ticket search", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  const end = new Date("2026-01-01T00:10:00.000Z");

  it("paginates fully, maps fields, and skips malformed items", async () => {
    const cache = cacheWith();
    const searchCalls: URL[] = [];
    const fake = makeFetch((url) => {
      if (url.pathname === "/api/v1/tickets/search") {
        searchCalls.push(url);
        const from = url.searchParams.get("from");
        if (from === "0") {
          return jsonResponse({ data: Array.from({ length: 100 }, (_, i) => ticket(i + 1)) });
        }
        if (from === "100") {
          return jsonResponse({
            data: [ticket(101, { ticketNumber: "T-101" }), { subject: "missing id" }],
          });
        }
        return jsonResponse({ data: [] });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    const tickets = await desk.searchTicketsModifiedBetween(start, end);

    expect(tickets).toHaveLength(101);
    expect(tickets[0]).toMatchObject({
      id: "1",
      ticketNumber: "1",
      subject: "Subject 1",
      priority: "High",
      threadCount: 2,
      accountId: "acc-1",
      accountName: "Example Client",
      webUrl: "https://desk.example.test/agent/ticket/1",
      lastThread: { channel: "EMAIL", isDraft: false, isForward: false, direction: "in" },
    });
    expect(tickets[100]).toMatchObject({ id: "101", ticketNumber: "T-101" });
    expect(searchCalls).toHaveLength(2);
    for (const call of searchCalls) {
      expect(call.searchParams.get("limit")).toBe("100");
      expect(call.searchParams.get("sortBy")).toBe("modifiedTime");
      expect(call.searchParams.get("modifiedTimeRange")).toBe(
        `${start.toISOString()},${end.toISOString()}`,
      );
    }
    expect(searchCalls.map((call) => call.searchParams.get("from"))).toEqual(["0", "100"]);
  });

  it("splits the time range when a scan reaches the 1000 result cap", async () => {
    const cache = new MemoryTokenCache();
    let searchCalls = 0;
    const broadRange = `${start.toISOString()},${end.toISOString()}`;
    const fake = makeFetch((url) => {
      if (url.pathname === "/oauth/v2/token") {
        return jsonResponse({ access_token: "token", expires_in: 3600 });
      }
      if (url.pathname === "/api/v1/tickets/search") {
        searchCalls += 1;
        const range = url.searchParams.get("modifiedTimeRange") ?? "";
        const from = Number(url.searchParams.get("from"));
        if (range === broadRange) {
          return jsonResponse({
            data: Array.from({ length: 100 }, (_, i) => ticket(from + i + 1)),
          });
        }
        return jsonResponse({ data: [ticket(1, { id: `narrow-${range}` })] });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, {
      fetch: fake.fetch,
      now: () => 1_000_000,
    });

    const tickets = await desk.searchTicketsModifiedBetween(start, end);

    expect(searchCalls).toBe(12);
    expect(tickets.map((item) => item.id)).toEqual([
      `narrow-${start.toISOString()},2026-01-01T00:05:00.000Z`,
      `narrow-2026-01-01T00:05:00.001Z,${end.toISOString()}`,
    ]);
  });

  it("rejects an invalid time range before making requests", async () => {
    const cache = cacheWith();
    const fake = makeFetch(() => {
      throw new Error("should not fetch");
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(
      desk.searchTicketsModifiedBetween(new Date("invalid"), end),
    ).rejects.toBeInstanceOf(DeskError);
    await expect(
      desk.searchTicketsModifiedBetween(end, start),
    ).rejects.toBeInstanceOf(DeskError);
    expect(fake.calls).toHaveLength(0);
  });

  it("throws on an unexpected search response shape", async () => {
    const cache = cacheWith();
    const fake = makeFetch(() => jsonResponse({ data: "not an array" }));
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.searchTicketsModifiedBetween(start, end)).rejects.toThrow(
      /Unexpected Zoho ticket search response/,
    );
  });
});

describe("DeskClient threads and accounts", () => {
  it("paginates threads oldest first and maps thread fields", async () => {
    const cache = cacheWith();
    const calls: URL[] = [];
    const fake = makeFetch((url) => {
      if (url.pathname === "/api/v1/tickets/t-1/threads") {
        calls.push(url);
        if (url.searchParams.get("from") === "0") {
          return jsonResponse({ data: Array.from({ length: 200 }, (_, i) => thread(i + 1)) });
        }
        return jsonResponse({
          data: [
            thread(201, {
              plainText: "Plain body",
              visibility: "private",
              status: "DRAFT",
              attachmentCount: undefined,
              attachments: [],
              author: { type: "agent", email: "hidden@example.test" },
            }),
          ],
        });
      }
      return new Response(null, { status: 404 });
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    const threads = await desk.listThreads("t-1");

    expect(threads).toHaveLength(201);
    expect(threads[200]).toMatchObject({
      id: "201",
      channel: "EMAIL",
      status: "DRAFT",
      visibility: "private",
      plainText: "Plain body",
      attachmentCount: 0,
      author: { type: "AGENT" },
    });
    expect(threads[200]?.author).toEqual({ type: "AGENT" });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.searchParams.get("limit")).toBe("200");
      expect(call.searchParams.get("sortBy")).toBe("sendDateTime");
    }
    expect(calls.map((call) => call.searchParams.get("from"))).toEqual(["0", "200"]);
  });

  it("returns an empty thread list for 204", async () => {
    const cache = cacheWith();
    const fake = makeFetch(() => new Response(null, { status: 204 }));
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.listThreads("t-1")).resolves.toEqual([]);
  });

  it("fetches thread full content", async () => {
    const cache = cacheWith();
    const fake = makeFetch((url) => {
      expect(url.href).toBe(
        "https://desk.example.test/api/v1/tickets/t-1/threads/th-1/fullContent",
      );
      return jsonResponse(
        thread(1, {
          id: "th-1",
          plainText: "Full reply",
          isDescriptionThread: true,
          attachmentCount: "1",
          author: { type: "END_USER" },
        }),
      );
    });
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getThreadFullContent("t-1", "th-1")).resolves.toMatchObject({
      id: "th-1",
      plainText: "Full reply",
      isDescriptionThread: true,
      attachmentCount: 1,
      author: { type: "END_USER" },
    });
  });

  it("rejects malformed thread responses", async () => {
    const cache = cacheWith();
    const fake = makeFetch(() => jsonResponse({ plainText: "missing id" }));
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getThreadFullContent("t-1", "th-1")).rejects.toThrow(
      /missing an id/,
    );
  });

  it("returns null when an account is not found and validates account responses", async () => {
    const cache = cacheWith();
    let response: Response = jsonResponse({ errorCode: "RESOURCE_NOT_FOUND" }, 404);
    const fake = makeFetch(() => response);
    const desk = new DeskClient(config, cache, { fetch: fake.fetch, now: () => 1_000_000 });

    await expect(desk.getAccount("missing")).resolves.toBeNull();

    response = jsonResponse({});
    await expect(desk.getAccount("acc-1")).rejects.toThrow(
      /Unexpected Zoho account response/,
    );

    response = jsonResponse({ id: "acc-1", accountName: "Example Client" });
    await expect(desk.getAccount("acc-1")).resolves.toEqual({
      id: "acc-1",
      accountName: "Example Client",
    });
  });
});
