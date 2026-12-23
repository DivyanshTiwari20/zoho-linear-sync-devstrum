import type { ClientRoute } from "./types";

export interface IssueRoute {
  teamId: string;
  projectId: string | null;
  assignToProjectLead: boolean;
  useTriageState: boolean;
}

export function mapPriority(priority: string | null | undefined): number {
  const value = priority?.trim().toLowerCase();
  switch (value) {
    case "urgent":
      return 1;
    case "high":
      return 2;
    case "medium":
      return 3;
    case "low":
      return 4;
    default:
      return 0;
  }
}

export function routeTicket(
  accountName: string | null | undefined,
  clientMap: ReadonlyMap<string, ClientRoute>,
  triageTeamId: string,
): IssueRoute {
  const key = accountName?.trim() ?? "";
  const route = key === "" ? undefined : clientMap.get(key);
  if (!route) {
    return {
      teamId: triageTeamId,
      projectId: null,
      assignToProjectLead: false,
      useTriageState: true,
    };
  }
  return {
    teamId: route.teamId,
    projectId: route.projectId,
    assignToProjectLead: true,
    useTriageState: false,
  };
}

export function isAtOrAfterStart(
  createdTime: string | null | undefined,
  syncStartAt: Date,
): boolean {
  if (!createdTime) {
    return false;
  }
  const created = Date.parse(createdTime);
  if (Number.isNaN(created) || Number.isNaN(syncStartAt.getTime())) {
    return false;
  }
  return created >= syncStartAt.getTime();
}
