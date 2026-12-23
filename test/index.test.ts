import { SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { handleScheduled } from "../src/index";
import type { Env } from "../src/types";

type ScheduleCalls = {
  names: string[];
  urls: string[];
  methods: string[];
};

function fakeNamespace(calls: ScheduleCalls): DurableObjectNamespace {
  return {
    idFromName(name: string): DurableObjectId {
      calls.names.push(name);
      return "fake-id" as unknown as DurableObjectId;
    },
    get(_id: DurableObjectId): DurableObjectStub {
      return {
        fetch(input: string | Request, init?: RequestInit): Promise<Response> {
          calls.urls.push(typeof input === "string" ? input : input.url);
          calls.methods.push(init?.method ?? "GET");
          return Promise.resolve(new Response("ok", { status: 200 }));
        },
      } as unknown as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;
}

function validEnv(calls: ScheduleCalls): Env {
  return {
    ZOHO_CLIENT_ID: "fake-client-id",
    ZOHO_CLIENT_SECRET: "fake-client-secret",
    ZOHO_REFRESH_TOKEN: "fake-refresh-token",
    ZOHO_ORG_ID: "fake-org-id",
    ZOHO_ACCOUNTS_URL: "https://accounts.example.test",
    ZOHO_API_URL: "https://desk.example.test/api/v1",
    LINEAR_API_KEY: "fake-linear-key",
    LINEAR_TRIAGE_TEAM_ID: "team-triage",
    CLIENT_MAP: "{}",
    SYNC_START_AT: "2026-01-01T00:00:00.000Z",
    DRY_RUN: "true",
    SYNC_INBOX: fakeNamespace(calls),
  };
}

describe("worker entrypoint", () => {
  it("returns 404 for HTTP requests", async () => {
    const response = await SELF.fetch("https://example.test/anything");

    expect(response.status).toBe(404);
  });

  it("logs a clear config error and never touches the Durable Object when config is missing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let touched = false;
    const namespace = {
      idFromName(): DurableObjectId {
        touched = true;
        throw new Error("should not be called");
      },
      get(): DurableObjectStub {
        touched = true;
        throw new Error("should not be called");
      },
    } as unknown as DurableObjectNamespace;
    const env = { SYNC_INBOX: namespace } as unknown as Env;

    await handleScheduled(env);

    expect(touched).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = String(errorSpy.mock.calls[0]?.[0]);
    expect(message).toContain("config error");
    expect(message).toContain("ZOHO_ACCOUNTS_URL is missing");
    expect(message).not.toContain("fake-client-secret");
    errorSpy.mockRestore();
  });

  it("invokes the default Durable Object with POST /run", async () => {
    const calls: ScheduleCalls = { names: [], urls: [], methods: [] };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await handleScheduled(validEnv(calls));

    expect(calls).toEqual({
      names: ["default"],
      urls: ["https://sync-inbox/run"],
      methods: ["POST"],
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
