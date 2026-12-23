import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config";
import type { ConfigEnv } from "../src/types";

function validEnv(overrides: Partial<ConfigEnv> = {}): ConfigEnv {
  return {
    ZOHO_CLIENT_ID: "fake-client-id",
    ZOHO_CLIENT_SECRET: "fake-client-secret",
    ZOHO_REFRESH_TOKEN: "fake-refresh-token",
    ZOHO_ORG_ID: "fake-org-id",
    ZOHO_ACCOUNTS_URL: "https://accounts.zoho.in/",
    ZOHO_API_URL: "https://desk.zoho.in/api/v1/",
    LINEAR_API_KEY: "fake-linear-key",
    LINEAR_TRIAGE_TEAM_ID: "00000000-0000-4000-8000-000000000010",
    CLIENT_MAP:
      '{" Example Client ":{"teamId":"team-1","projectId":"project-1"},"Empty Lead":{"teamId":"team-2","projectId":"project-2"}}',
    SYNC_START_AT: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseConfig", () => {
  it("parses a valid config and normalizes base URLs and client names", () => {
    const config = parseConfig(validEnv({ MAX_TICKETS_PER_RUN: "7" }));

    expect(config.zohoAccountsUrl).toBe("https://accounts.zoho.in");
    expect(config.zohoApiUrl).toBe("https://desk.zoho.in/api/v1");
    expect(config.syncStartAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(config.clientMap.get("Example Client")).toEqual({
      teamId: "team-1",
      projectId: "project-1",
    });
    expect(config.clientMap.get("Empty Lead")).toEqual({
      teamId: "team-2",
      projectId: "project-2",
    });
    expect(config.dryRun).toBe(true);
    expect(config.syncAgentReplies).toBe(false);
    expect(config.maxTicketsPerRun).toBe(7);
    expect(config.alertWebhookUrl).toBeUndefined();
  });

  it("defaults max tickets per run to 5", () => {
    expect(parseConfig(validEnv()).maxTicketsPerRun).toBe(5);
    expect(parseConfig(validEnv({ MAX_TICKETS_PER_RUN: " " })).maxTicketsPerRun).toBe(5);
  });

  it("turns off dry run only for exactly false", () => {
    expect(parseConfig(validEnv({ DRY_RUN: "false" })).dryRun).toBe(false);
    for (const value of [undefined, "", "true", "TRUE", "False", " false "]) {
      expect(parseConfig(validEnv({ DRY_RUN: value })).dryRun).toBe(true);
    }
  });

  it("enables agent replies only for true or false", () => {
    expect(parseConfig(validEnv({ SYNC_AGENT_REPLIES: "true" })).syncAgentReplies).toBe(true);
    expect(parseConfig(validEnv({ SYNC_AGENT_REPLIES: "false" })).syncAgentReplies).toBe(false);
    expect(() => parseConfig(validEnv({ SYNC_AGENT_REPLIES: "TRUE" }))).toThrow(ConfigError);
  });

  it("accepts an absolute https alert webhook without changing it", () => {
    const webhook = "https://hooks.example.test/services/abc?channel=alerts";
    expect(parseConfig(validEnv({ ALERT_WEBHOOK_URL: ` ${webhook} ` })).alertWebhookUrl).toBe(
      webhook,
    );
    expect(parseConfig(validEnv({ ALERT_WEBHOOK_URL: "  " })).alertWebhookUrl).toBeUndefined();
  });

  it("rejects a missing required value without leaking other values", () => {
    const env = validEnv();
    delete env.LINEAR_API_KEY;
    expect(() => parseConfig(env)).toThrow(/LINEAR_API_KEY is missing/);
    try {
      parseConfig(env);
    } catch (error) {
      expect(String(error)).not.toContain("fake-client-secret");
    }
  });

  it("rejects an invalid start time", () => {
    expect(() => parseConfig(validEnv({ SYNC_START_AT: "not-a-date" }))).toThrow(
      /SYNC_START_AT must be a valid ISO date-time/,
    );
    expect(() => parseConfig(validEnv({ SYNC_START_AT: "" }))).toThrow(/SYNC_START_AT is missing/);
  });

  it("validates configured URLs", () => {
    expect(() => parseConfig(validEnv({ ZOHO_API_URL: "http://desk.zoho.in/api/v1" }))).toThrow(
      /ZOHO_API_URL must use https/,
    );
    expect(() => parseConfig(validEnv({ ZOHO_ACCOUNTS_URL: "not a url" }))).toThrow(
      /ZOHO_ACCOUNTS_URL must be a valid URL/,
    );
    expect(() => parseConfig(validEnv({ ALERT_WEBHOOK_URL: "http://hooks.example.test" }))).toThrow(
      /ALERT_WEBHOOK_URL must use https/,
    );
  });

  it("rejects invalid client maps", () => {
    expect(() => parseConfig(validEnv({ CLIENT_MAP: "not json" }))).toThrow(
      /CLIENT_MAP must be valid JSON/,
    );
    expect(() => parseConfig(validEnv({ CLIENT_MAP: "[]" }))).toThrow(
      /CLIENT_MAP must be a JSON object/,
    );
    expect(() =>
      parseConfig(validEnv({ CLIENT_MAP: '{"Client":{"projectId":"project-1"}}' })),
    ).toThrow(/missing teamId/);
    expect(() =>
      parseConfig(validEnv({ CLIENT_MAP: '{"Client":{"teamId":"team-1","projectId":""}}' })),
    ).toThrow(/missing projectId/);
    expect(() =>
      parseConfig(
        validEnv({
          CLIENT_MAP:
            '{"Client":{"teamId":"team-1","projectId":"project-1"}," Client ":{"teamId":"team-2","projectId":"project-2"}}',
        }),
      ),
    ).toThrow(/duplicate client names/);
  });

  it("rejects invalid max tickets per run values", () => {
    for (const value of ["0", "101", "2.5", "-1", "many"]) {
      expect(() => parseConfig(validEnv({ MAX_TICKETS_PER_RUN: value }))).toThrow(
        /MAX_TICKETS_PER_RUN/,
      );
    }
  });
});
