import type { AppConfig, ClientRoute, ConfigEnv } from "./types";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function requiredString(env: ConfigEnv, name: keyof ConfigEnv): string {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${String(name)} is missing`);
  }
  return value.trim();
}

function validateHttpsUrl(name: keyof ConfigEnv, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${String(name)} must be a valid URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new ConfigError(`${String(name)} must use https`);
  }
  return value;
}

function parseClientMap(value: string): ReadonlyMap<string, ClientRoute> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ConfigError("CLIENT_MAP must be valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError("CLIENT_MAP must be a JSON object");
  }

  const entries = new Map<string, ClientRoute>();
  for (const [rawName, rawRoute] of Object.entries(parsed as Record<string, unknown>)) {
    const name = rawName.trim();
    if (name === "") {
      throw new ConfigError("CLIENT_MAP contains an empty client name");
    }
    if (entries.has(name)) {
      throw new ConfigError("CLIENT_MAP contains duplicate client names");
    }
    if (rawRoute === null || typeof rawRoute !== "object" || Array.isArray(rawRoute)) {
      throw new ConfigError(`CLIENT_MAP entry "${name}" must be an object`);
    }
    const route = rawRoute as Record<string, unknown>;
    const teamId = route.teamId;
    const projectId = route.projectId;
    if (typeof teamId !== "string" || teamId.trim() === "") {
      throw new ConfigError(`CLIENT_MAP entry "${name}" is missing teamId`);
    }
    if (typeof projectId !== "string" || projectId.trim() === "") {
      throw new ConfigError(`CLIENT_MAP entry "${name}" is missing projectId`);
    }
    entries.set(name, { teamId: teamId.trim(), projectId: projectId.trim() });
  }
  return entries;
}

function parseSyncStartAt(value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ConfigError("SYNC_START_AT must be a valid ISO date-time");
  }
  return parsed;
}

function parseAgentReplies(value: string | undefined): boolean {
  const raw = value?.trim() || "false";
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  throw new ConfigError('SYNC_AGENT_REPLIES must be "true" or "false"');
}

function parseMaxTicketsPerRun(value: string | undefined): number {
  const raw = value?.trim();
  if (!raw) {
    return 5;
  }
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError("MAX_TICKETS_PER_RUN must be an integer from 1 to 100");
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ConfigError("MAX_TICKETS_PER_RUN must be an integer from 1 to 100");
  }
  return parsed;
}

function parseOptionalWebhook(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }
  const trimmed = value.trim();
  return validateHttpsUrl("ALERT_WEBHOOK_URL", trimmed);
}

export function parseConfig(env: ConfigEnv): AppConfig {
  const zohoAccountsUrl = validateHttpsUrl(
    "ZOHO_ACCOUNTS_URL",
    requiredString(env, "ZOHO_ACCOUNTS_URL"),
  ).replace(/\/+$/, "");
  const zohoApiUrl = validateHttpsUrl(
    "ZOHO_API_URL",
    requiredString(env, "ZOHO_API_URL"),
  ).replace(/\/+$/, "");
  return {
    zohoClientId: requiredString(env, "ZOHO_CLIENT_ID"),
    zohoClientSecret: requiredString(env, "ZOHO_CLIENT_SECRET"),
    zohoRefreshToken: requiredString(env, "ZOHO_REFRESH_TOKEN"),
    zohoOrgId: requiredString(env, "ZOHO_ORG_ID"),
    zohoAccountsUrl,
    zohoApiUrl,
    linearApiKey: requiredString(env, "LINEAR_API_KEY"),
    linearTriageTeamId: requiredString(env, "LINEAR_TRIAGE_TEAM_ID"),
    clientMap: parseClientMap(requiredString(env, "CLIENT_MAP")),
    syncStartAt: parseSyncStartAt(requiredString(env, "SYNC_START_AT")),
    dryRun: env.DRY_RUN !== "false",
    syncAgentReplies: parseAgentReplies(env.SYNC_AGENT_REPLIES),
    maxTicketsPerRun: parseMaxTicketsPerRun(env.MAX_TICKETS_PER_RUN),
    alertWebhookUrl: parseOptionalWebhook(env.ALERT_WEBHOOK_URL),
  };
}
