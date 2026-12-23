export interface ClientRoute {
  teamId: string;
  projectId: string;
}

export interface ConfigEnv {
  ZOHO_CLIENT_ID?: string;
  ZOHO_CLIENT_SECRET?: string;
  ZOHO_REFRESH_TOKEN?: string;
  ZOHO_ORG_ID?: string;
  ZOHO_ACCOUNTS_URL?: string;
  ZOHO_API_URL?: string;
  LINEAR_API_KEY?: string;
  LINEAR_TRIAGE_TEAM_ID?: string;
  CLIENT_MAP?: string;
  SYNC_START_AT?: string;
  DRY_RUN?: string;
  SYNC_AGENT_REPLIES?: string;
  MAX_TICKETS_PER_RUN?: string;
  ALERT_WEBHOOK_URL?: string;
}

export interface Env extends ConfigEnv {
  SYNC_INBOX: DurableObjectNamespace;
}

export interface AppConfig {
  zohoClientId: string;
  zohoClientSecret: string;
  zohoRefreshToken: string;
  zohoOrgId: string;
  zohoAccountsUrl: string;
  zohoApiUrl: string;
  linearApiKey: string;
  linearTriageTeamId: string;
  clientMap: ReadonlyMap<string, ClientRoute>;
  syncStartAt: Date;
  dryRun: boolean;
  syncAgentReplies: boolean;
  maxTicketsPerRun: number;
  alertWebhookUrl: string | undefined;
}

export interface ZohoAuthor {
  type?: string;
}

export interface ZohoThread {
  id: string;
  channel?: string;
  status?: string;
  direction?: string;
  contentType?: string;
  content?: string;
  plainText?: string;
  isForward?: boolean;
  isPrivate?: boolean;
  visibility?: string;
  isDescriptionThread?: boolean;
  attachmentIds?: string[];
  attachmentCount?: number;
  createdTime?: string;
  author?: ZohoAuthor;
}

export interface ZohoAccount {
  id?: string;
  accountName?: string;
}

export interface ZohoTicket {
  id: string;
  ticketNumber?: string;
  subject?: string;
  priority?: string;
  createdTime?: string;
  modifiedTime?: string;
  threadCount?: number;
  customerResponseTime?: string;
  status?: string;
  statusType?: string;
  channel?: string;
  email?: string;
  webUrl?: string;
  accountId?: string;
  accountName?: string;
  lastThread?: {
    channel?: string;
    isDraft?: boolean;
    isForward?: boolean;
    direction?: string;
  };
}

export interface TicketState {
  issueId: string;
  copiedThreadIds: string[];
  lastSeenChange: string;
}
