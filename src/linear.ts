import { LinearClient, LinearError } from "@linear/sdk";
import type { IssueRoute } from "./policy";

export interface LinearIssueRef {
  id: string;
}

export interface LinearCommentRef {
  id: string;
}

export interface LinearIssueFilter {
  id?: { eq: string };
  attachments?: { some: { url: { eq: string } } };
}

export interface LinearIssueCreateRequest {
  id: string;
  teamId: string;
  title: string;
  description: string;
  priority: number;
  projectId?: string;
  assigneeId?: string;
  stateId?: string;
}

export interface LinearCommentCreateRequest {
  id: string;
  issueId: string;
  body: string;
}

export interface LinearAttachmentCreateRequest {
  issueId: string;
  url: string;
  title: string;
}

export interface LinearIssuePayloadLike {
  success: boolean;
  issue?: Promise<LinearIssueRef> | undefined;
  issueId?: string | undefined;
}

export interface LinearCommentPayloadLike {
  success: boolean;
  comment?: Promise<LinearCommentRef> | undefined;
  commentId?: string | undefined;
}

export interface LinearAttachmentPayloadLike {
  success: boolean;
}

export interface LinearSdk {
  issues(variables: {
    filter: LinearIssueFilter;
    first: number;
    includeArchived: boolean;
  }): Promise<{ nodes: LinearIssueRef[] }>;
  comments(variables: {
    filter: { id: { eq: string } };
    first: number;
    includeArchived: boolean;
  }): Promise<{ nodes: LinearCommentRef[] }>;
  project(id: string): Promise<{ leadId?: string | undefined }>;
  team(id: string): Promise<{
    triageIssueStateId?: string | undefined;
    defaultIssueStateId?: string | undefined;
  }>;
  createIssue(input: LinearIssueCreateRequest): Promise<LinearIssuePayloadLike>;
  createComment(input: LinearCommentCreateRequest): Promise<LinearCommentPayloadLike>;
  createAttachment(input: LinearAttachmentCreateRequest): Promise<LinearAttachmentPayloadLike>;
}

export interface LinearClientErrorDetails {
  status?: number;
  code?: string;
  retryable: boolean;
}

export class LinearClientError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly retryable: boolean;

  constructor(message: string, details: LinearClientErrorDetails) {
    super(message);
    this.name = "LinearClientError";
    this.status = details.status;
    this.code = details.code;
    this.retryable = details.retryable;
  }
}

function isRetryable(status: number | undefined, code: string | undefined): boolean {
  if (status === 429 || (status !== undefined && status >= 500)) {
    return true;
  }
  return (
    code === "Ratelimited" ||
    code === "NetworkError" ||
    code === "InternalError" ||
    code === "LockTimeout" ||
    code === "UsageLimitExceeded"
  );
}

function wrapLinearError(error: unknown): LinearClientError {
  if (error instanceof LinearClientError) {
    return error;
  }
  if (error instanceof LinearError) {
    const status = typeof error.status === "number" ? error.status : undefined;
    const code =
      typeof error.type === "string"
        ? error.type
        : error.errors?.[0]?.type === undefined
          ? undefined
          : String(error.errors[0].type);
    const parts = ["Linear request failed"];
    if (status !== undefined) {
      parts.push(`status ${status}`);
    }
    if (code !== undefined) {
      parts.push(code);
    }
    return new LinearClientError(parts.join(" "), {
      status,
      code,
      retryable: isRetryable(status, code),
    });
  }
  return new LinearClientError("Linear request failed", { retryable: true });
}

export interface IssueSettings {
  teamId: string;
  projectId: string | null;
  assigneeId: string | null;
  stateId: string | null;
}

export interface EnsureIssueInput {
  id: string;
  ticketUrl: string;
  title: string;
  description: string;
  priority: number;
  settings: IssueSettings;
}

export interface EnsureIssueResult {
  issueId: string;
  created: boolean;
}

export interface EnsureCommentInput {
  id: string;
  issueId: string;
  body: string;
}

export interface EnsureCommentResult {
  commentId: string;
  created: boolean;
}

export class LinearService {
  private readonly sdk: LinearSdk;

  constructor(sdk: LinearSdk) {
    this.sdk = sdk;
  }

  static fromApiKey(apiKey: string): LinearService {
    return new LinearService(new LinearClient({ apiKey }));
  }

  async resolveIssueSettings(route: IssueRoute): Promise<IssueSettings> {
    if (route.projectId === null) {
      return {
        teamId: route.teamId,
        projectId: null,
        assigneeId: null,
        stateId: await this.getTriageStateId(route.teamId),
      };
    }
    let assigneeId: string | null = null;
    if (route.assignToProjectLead) {
      assigneeId = await this.getProjectLeadId(route.projectId);
    }
    const stateId =
      route.useTriageState || assigneeId === null
        ? await this.getTriageStateId(route.teamId)
        : null;
    return {
      teamId: route.teamId,
      projectId: route.projectId,
      assigneeId,
      stateId,
    };
  }

  async findIssue(issueId: string, ticketUrl: string): Promise<LinearIssueRef | null> {
    const byId = await this.findIssueById(issueId);
    if (byId !== null) {
      return byId;
    }
    return this.findIssueByTicketUrl(ticketUrl);
  }

  async ensureIssue(input: EnsureIssueInput): Promise<EnsureIssueResult> {
    const existing = await this.findIssue(input.id, input.ticketUrl);
    if (existing !== null) {
      await this.attachTicketLink(existing.id, input.ticketUrl, input.title);
      return { issueId: existing.id, created: false };
    }

    let issueId: string;
    let created = true;
    try {
      issueId = await this.createIssue(input);
    } catch (error) {
      const recovered = await this.tryFindIssueById(input.id);
      if (recovered === null) {
        throw error;
      }
      issueId = recovered.id;
      created = false;
    }
    await this.attachTicketLink(issueId, input.ticketUrl, input.title);
    return { issueId, created };
  }

  async ensureComment(input: EnsureCommentInput): Promise<EnsureCommentResult> {
    const existing = await this.tryFindCommentById(input.id);
    if (existing !== null) {
      return { commentId: existing.id, created: false };
    }
    try {
      const comment = await this.run(() => this.sdk.createComment(input));
      if (!comment.success) {
        throw new LinearClientError("Linear did not confirm comment creation", {
          retryable: false,
        });
      }
      const commentId = await this.commentIdFromPayload(comment, input.id);
      return { commentId, created: true };
    } catch (error) {
      const recovered = await this.tryFindCommentById(input.id);
      if (recovered !== null) {
        return { commentId: recovered.id, created: false };
      }
      throw error;
    }
  }

  private async findIssueById(id: string): Promise<LinearIssueRef | null> {
    const connection = await this.run(() =>
      this.sdk.issues({
        filter: { id: { eq: id } },
        first: 1,
        includeArchived: true,
      }),
    );
    const issue = connection.nodes[0];
    return issue ? { id: issue.id } : null;
  }

  private async findIssueByTicketUrl(url: string): Promise<LinearIssueRef | null> {
    const connection = await this.run(() =>
      this.sdk.issues({
        filter: { attachments: { some: { url: { eq: url } } } },
        first: 1,
        includeArchived: true,
      }),
    );
    const issue = connection.nodes[0];
    return issue ? { id: issue.id } : null;
  }

  private async tryFindIssueById(id: string): Promise<LinearIssueRef | null> {
    try {
      return await this.findIssueById(id);
    } catch {
      return null;
    }
  }

  private async tryFindCommentById(id: string): Promise<LinearCommentRef | null> {
    try {
      const connection = await this.run(() =>
        this.sdk.comments({
          filter: { id: { eq: id } },
          first: 1,
          includeArchived: true,
        }),
      );
      const comment = connection.nodes[0];
      return comment ? { id: comment.id } : null;
    } catch {
      return null;
    }
  }

  private async getProjectLeadId(projectId: string): Promise<string | null> {
    const project = await this.run(() => this.sdk.project(projectId));
    return project.leadId ?? null;
  }

  private async getTriageStateId(teamId: string): Promise<string | null> {
    const team = await this.run(() => this.sdk.team(teamId));
    return team.triageIssueStateId ?? team.defaultIssueStateId ?? null;
  }

  private async createIssue(input: EnsureIssueInput): Promise<string> {
    const request: LinearIssueCreateRequest = {
      id: input.id,
      teamId: input.settings.teamId,
      title: input.title,
      description: input.description,
      priority: input.priority,
    };
    if (input.settings.projectId !== null) {
      request.projectId = input.settings.projectId;
    }
    if (input.settings.assigneeId !== null) {
      request.assigneeId = input.settings.assigneeId;
    }
    if (input.settings.stateId !== null) {
      request.stateId = input.settings.stateId;
    }
    const payload = await this.run(() => this.sdk.createIssue(request));
    if (!payload.success) {
      throw new LinearClientError("Linear did not confirm issue creation", {
        retryable: false,
      });
    }
    const issue = payload.issue === undefined ? undefined : await payload.issue;
    return issue?.id ?? payload.issueId ?? input.id;
  }

  private async commentIdFromPayload(
    payload: LinearCommentPayloadLike,
    fallbackId: string,
  ): Promise<string> {
    const comment = payload.comment === undefined ? undefined : await payload.comment;
    return comment?.id ?? payload.commentId ?? fallbackId;
  }

  private async attachTicketLink(issueId: string, url: string, title: string): Promise<void> {
    const payload = await this.run(() =>
      this.sdk.createAttachment({ issueId, url, title }),
    );
    if (!payload.success) {
      throw new LinearClientError("Linear did not confirm attachment creation", {
        retryable: false,
      });
    }
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw wrapLinearError(error);
    }
  }
}
