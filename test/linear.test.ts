import { LinearError } from "@linear/sdk";
import { describe, expect, it } from "vitest";
import type { IssueRoute } from "../src/policy";
import {
  LinearClientError,
  LinearService,
  type LinearAttachmentCreateRequest,
  type LinearCommentCreateRequest,
  type LinearCommentPayloadLike,
  type LinearCommentRef,
  type LinearIssueCreateRequest,
  type LinearIssueFilter,
  type LinearIssuePayloadLike,
  type LinearIssueRef,
  type LinearSdk,
} from "../src/linear";

interface RecordedIssuesQuery {
  filter: LinearIssueFilter;
  first: number;
  includeArchived: boolean;
}

class FakeSdk implements LinearSdk {
  issueQueries: RecordedIssuesQuery[] = [];
  commentQueries: Array<{ filter: { id: { eq: string } }; first: number; includeArchived: boolean }> =
    [];
  projectIds: string[] = [];
  teamIds: string[] = [];
  createdIssues: LinearIssueCreateRequest[] = [];
  createdComments: LinearCommentCreateRequest[] = [];
  createdAttachments: LinearAttachmentCreateRequest[] = [];

  issuesById = new Map<string, string>();
  issuesByUrl = new Map<string, string>();
  commentsById = new Map<string, string>();
  projectLeads = new Map<string, string | undefined>();
  teamTriageStates = new Map<string, string | undefined>();
  teamDefaultStates = new Map<string, string | undefined>();

  createIssueBehavior:
    | ((input: LinearIssueCreateRequest) => Promise<LinearIssuePayloadLike>)
    | undefined;
  createCommentBehavior:
    | ((input: LinearCommentCreateRequest) => Promise<LinearCommentPayloadLike>)
    | undefined;
  createAttachmentBehavior:
    | ((input: LinearAttachmentCreateRequest) => Promise<{ success: boolean }>)
    | undefined;

  async issues(variables: RecordedIssuesQuery): Promise<{ nodes: LinearIssueRef[] }> {
    this.issueQueries.push(variables);
    const id = variables.filter.id?.eq;
    if (id !== undefined) {
      const issueId = this.issuesById.get(id);
      return { nodes: issueId === undefined ? [] : [{ id: issueId }] };
    }
    const url = variables.filter.attachments?.some.url.eq;
    if (url !== undefined) {
      const issueId = this.issuesByUrl.get(url);
      return { nodes: issueId === undefined ? [] : [{ id: issueId }] };
    }
    return { nodes: [] };
  }

  async comments(variables: {
    filter: { id: { eq: string } };
    first: number;
    includeArchived: boolean;
  }): Promise<{ nodes: LinearCommentRef[] }> {
    this.commentQueries.push(variables);
    const commentId = this.commentsById.get(variables.filter.id.eq);
    return { nodes: commentId === undefined ? [] : [{ id: commentId }] };
  }

  async project(id: string): Promise<{ leadId?: string | undefined }> {
    this.projectIds.push(id);
    return { leadId: this.projectLeads.get(id) };
  }

  async team(id: string): Promise<{
    triageIssueStateId?: string | undefined;
    defaultIssueStateId?: string | undefined;
  }> {
    this.teamIds.push(id);
    return {
      triageIssueStateId: this.teamTriageStates.get(id),
      defaultIssueStateId: this.teamDefaultStates.get(id),
    };
  }

  async createIssue(input: LinearIssueCreateRequest): Promise<LinearIssuePayloadLike> {
    this.createdIssues.push(input);
    if (this.createIssueBehavior !== undefined) {
      return this.createIssueBehavior(input);
    }
    return { success: true, issue: Promise.resolve({ id: `linear-${input.id}` }) };
  }

  async createComment(input: LinearCommentCreateRequest): Promise<LinearCommentPayloadLike> {
    this.createdComments.push(input);
    if (this.createCommentBehavior !== undefined) {
      return this.createCommentBehavior(input);
    }
    return { success: true, comment: Promise.resolve({ id: `linear-${input.id}` }) };
  }

  async createAttachment(input: LinearAttachmentCreateRequest): Promise<{ success: boolean }> {
    this.createdAttachments.push(input);
    if (this.createAttachmentBehavior !== undefined) {
      return this.createAttachmentBehavior(input);
    }
    return { success: true };
  }
}

const knownRoute: IssueRoute = {
  teamId: "team-1",
  projectId: "project-1",
  assignToProjectLead: true,
  useTriageState: false,
};

const unknownRoute: IssueRoute = {
  teamId: "triage-team",
  projectId: null,
  assignToProjectLead: false,
  useTriageState: true,
};

function systemError(status: number): LinearError {
  return new LinearError({ response: { status } });
}

describe("LinearService.resolveIssueSettings", () => {
  it("assigns the project lead and leaves the state to the project default", async () => {
    const sdk = new FakeSdk();
    sdk.projectLeads.set("project-1", "lead-1");
    sdk.teamTriageStates.set("team-1", "should-not-be-used");
    const service = new LinearService(sdk);

    const settings = await service.resolveIssueSettings(knownRoute);

    expect(settings).toEqual({
      teamId: "team-1",
      projectId: "project-1",
      assigneeId: "lead-1",
      stateId: null,
    });
    expect(sdk.projectIds).toEqual(["project-1"]);
    expect(sdk.teamIds).toEqual([]);
  });

  it("leaves a project without a lead unassigned and uses the team triage state", async () => {
    const sdk = new FakeSdk();
    sdk.projectLeads.set("project-1", undefined);
    sdk.teamTriageStates.set("team-1", "triage-state");
    const service = new LinearService(sdk);

    const settings = await service.resolveIssueSettings(knownRoute);

    expect(settings).toEqual({
      teamId: "team-1",
      projectId: "project-1",
      assigneeId: null,
      stateId: "triage-state",
    });
  });

  it("falls back to the team default state when there is no triage state", async () => {
    const sdk = new FakeSdk();
    sdk.projectLeads.set("project-1", undefined);
    sdk.teamTriageStates.set("team-1", undefined);
    sdk.teamDefaultStates.set("team-1", "default-state");
    const service = new LinearService(sdk);

    const settings = await service.resolveIssueSettings(knownRoute);

    expect(settings.stateId).toBe("default-state");
  });

  it("sends an unknown client to the triage team with no project, no assignee, and the triage state", async () => {
    const sdk = new FakeSdk();
    sdk.teamTriageStates.set("triage-team", "triage-state");
    const service = new LinearService(sdk);

    const settings = await service.resolveIssueSettings(unknownRoute);

    expect(settings).toEqual({
      teamId: "triage-team",
      projectId: null,
      assigneeId: null,
      stateId: "triage-state",
    });
    expect(sdk.projectIds).toEqual([]);
    expect(sdk.teamIds).toEqual(["triage-team"]);
  });
});

describe("LinearService.ensureIssue", () => {
  it("creates an issue with the deterministic ID and links the Zoho ticket URL", async () => {
    const sdk = new FakeSdk();
    const service = new LinearService(sdk);

    const result = await service.ensureIssue({
      id: "deterministic-issue-id",
      ticketUrl: "https://desk.example.test/ticket/1",
      title: "[#1] Example",
      description: "Client: Example",
      priority: 2,
      settings: {
        teamId: "team-1",
        projectId: "project-1",
        assigneeId: "lead-1",
        stateId: null,
      },
    });

    expect(result).toEqual({ issueId: "linear-deterministic-issue-id", created: true });
    expect(sdk.createdIssues).toEqual([
      {
        id: "deterministic-issue-id",
        teamId: "team-1",
        projectId: "project-1",
        assigneeId: "lead-1",
        title: "[#1] Example",
        description: "Client: Example",
        priority: 2,
      },
    ]);
    expect(sdk.createdAttachments).toEqual([
      {
        issueId: "linear-deterministic-issue-id",
        url: "https://desk.example.test/ticket/1",
        title: "[#1] Example",
      },
    ]);
  });

  it("reuses an issue found by deterministic ID and does not update it", async () => {
    const sdk = new FakeSdk();
    sdk.issuesById.set("deterministic-issue-id", "existing-issue");
    const service = new LinearService(sdk);

    const result = await service.ensureIssue({
      id: "deterministic-issue-id",
      ticketUrl: "https://desk.example.test/ticket/1",
      title: "[#1] Example",
      description: "Client: Example",
      priority: 0,
      settings: {
        teamId: "team-1",
        projectId: null,
        assigneeId: null,
        stateId: "triage-state",
      },
    });

    expect(result).toEqual({ issueId: "existing-issue", created: false });
    expect(sdk.createdIssues).toEqual([]);
    expect(sdk.createdAttachments).toHaveLength(1);
    expect(sdk.issueQueries[0]?.filter.id?.eq).toBe("deterministic-issue-id");
    expect(sdk.issueQueries[0]?.includeArchived).toBe(true);
  });

  it("reuses an issue found by Zoho ticket URL when memory was lost", async () => {
    const sdk = new FakeSdk();
    sdk.issuesByUrl.set("https://desk.example.test/ticket/1", "existing-by-url");
    const service = new LinearService(sdk);

    const result = await service.ensureIssue({
      id: "deterministic-issue-id",
      ticketUrl: "https://desk.example.test/ticket/1",
      title: "[#1] Example",
      description: "Client: Example",
      priority: 3,
      settings: {
        teamId: "team-1",
        projectId: "project-1",
        assigneeId: "lead-1",
        stateId: null,
      },
    });

    expect(result).toEqual({ issueId: "existing-by-url", created: false });
    expect(sdk.createdIssues).toEqual([]);
    expect(sdk.issueQueries[1]?.filter.attachments?.some.url.eq).toBe(
      "https://desk.example.test/ticket/1",
    );
  });

  it("counts an existing deterministic issue as success after a create error", async () => {
    const sdk = new FakeSdk();
    sdk.createIssueBehavior = (input) => {
      sdk.issuesById.set(input.id, "recovered-issue");
      return Promise.reject(systemError(400));
    };
    const service = new LinearService(sdk);

    const result = await service.ensureIssue({
      id: "deterministic-issue-id",
      ticketUrl: "https://desk.example.test/ticket/1",
      title: "[#1] Example",
      description: "Client: Example",
      priority: 1,
      settings: {
        teamId: "team-1",
        projectId: null,
        assigneeId: null,
        stateId: null,
      },
    });

    expect(result).toEqual({ issueId: "recovered-issue", created: false });
    expect(sdk.createdAttachments).toHaveLength(1);
  });

  it("throws and does not attach when Linear rejects the issue", async () => {
    const sdk = new FakeSdk();
    sdk.createIssueBehavior = () => Promise.resolve({ success: false });
    const service = new LinearService(sdk);

    await expect(
      service.ensureIssue({
        id: "deterministic-issue-id",
        ticketUrl: "https://desk.example.test/ticket/1",
        title: "[#1] Example",
        description: "Client: Example",
        priority: 0,
        settings: {
          teamId: "team-1",
          projectId: null,
          assigneeId: null,
          stateId: null,
        },
      }),
    ).rejects.toMatchObject({ name: "LinearClientError", retryable: false });
    expect(sdk.createdAttachments).toEqual([]);
  });

  it("throws when the ticket link cannot be created", async () => {
    const sdk = new FakeSdk();
    sdk.createAttachmentBehavior = (input) => {
      sdk.createdAttachments.push(input);
      return Promise.resolve({ success: false });
    };
    const service = new LinearService(sdk);

    await expect(
      service.ensureIssue({
        id: "deterministic-issue-id",
        ticketUrl: "https://desk.example.test/ticket/1",
        title: "[#1] Example",
        description: "Client: Example",
        priority: 0,
        settings: {
          teamId: "team-1",
          projectId: null,
          assigneeId: null,
          stateId: null,
        },
      }),
    ).rejects.toBeInstanceOf(LinearClientError);
  });
});

describe("LinearService.ensureComment", () => {
  it("creates a comment with the deterministic ID", async () => {
    const sdk = new FakeSdk();
    const service = new LinearService(sdk);

    const result = await service.ensureComment({
      id: "deterministic-comment-id",
      issueId: "issue-1",
      body: "**Client** · 2026-01-01T00:00:00.000Z\n\nHello",
    });

    expect(result).toEqual({
      commentId: "linear-deterministic-comment-id",
      created: true,
    });
    expect(sdk.createdComments).toEqual([
      {
        id: "deterministic-comment-id",
        issueId: "issue-1",
        body: "**Client** · 2026-01-01T00:00:00.000Z\n\nHello",
      },
    ]);
  });

  it("does not create the same comment twice", async () => {
    const sdk = new FakeSdk();
    sdk.commentsById.set("deterministic-comment-id", "existing-comment");
    const service = new LinearService(sdk);

    const result = await service.ensureComment({
      id: "deterministic-comment-id",
      issueId: "issue-1",
      body: "Hello",
    });

    expect(result).toEqual({ commentId: "existing-comment", created: false });
    expect(sdk.createdComments).toEqual([]);
  });

  it("recovers when a comment create error happened after Linear stored the comment", async () => {
    const sdk = new FakeSdk();
    sdk.createCommentBehavior = (input) => {
      sdk.commentsById.set(input.id, "recovered-comment");
      return Promise.reject(systemError(500));
    };
    const service = new LinearService(sdk);

    const result = await service.ensureComment({
      id: "deterministic-comment-id",
      issueId: "issue-1",
      body: "Hello",
    });

    expect(result).toEqual({ commentId: "recovered-comment", created: false });
  });

  it("surfaces a retryable rate-limit error when the comment is still missing", async () => {
    const sdk = new FakeSdk();
    sdk.createCommentBehavior = () => Promise.reject(systemError(429));
    const service = new LinearService(sdk);

    await expect(
      service.ensureComment({
        id: "deterministic-comment-id",
        issueId: "issue-1",
        body: "Hello",
      }),
    ).rejects.toMatchObject({
      name: "LinearClientError",
      status: 429,
      retryable: true,
    });
  });
});

describe("LinearService error mapping", () => {
  it("maps SDK errors to safe retryable statuses without leaking messages", async () => {
    const sdk = new FakeSdk();
    sdk.createIssueBehavior = () => Promise.reject(systemError(401));
    const service = new LinearService(sdk);

    await expect(
      service.ensureIssue({
        id: "deterministic-issue-id",
        ticketUrl: "https://desk.example.test/ticket/1",
        title: "[#1] Example",
        description: "Client: Example",
        priority: 0,
        settings: {
          teamId: "team-1",
          projectId: null,
          assigneeId: null,
          stateId: null,
        },
      }),
    ).rejects.toMatchObject({
      name: "LinearClientError",
      status: 401,
      retryable: false,
    });
  });

  it("treats unknown errors as retryable and hides their details", async () => {
    const sdk = new FakeSdk();
    sdk.team = () => Promise.reject(new Error("secret-looking detail"));
    const service = new LinearService(sdk);

    await expect(service.resolveIssueSettings(unknownRoute)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof LinearClientError &&
        error.message === "Linear request failed" &&
        error.retryable,
    );
  });
});
