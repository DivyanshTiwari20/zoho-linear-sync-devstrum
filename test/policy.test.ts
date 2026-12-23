import { describe, expect, it } from "vitest";
import { isAtOrAfterStart, mapPriority, routeTicket } from "../src/policy";
import type { ClientRoute } from "../src/types";

const clientMap = new Map<string, ClientRoute>([
  ["Example Client", { teamId: "team-1", projectId: "project-1" }],
]);

describe("mapPriority", () => {
  it("maps Zoho priorities to Linear priorities", () => {
    expect(mapPriority("Urgent")).toBe(1);
    expect(mapPriority("HIGH")).toBe(2);
    expect(mapPriority(" medium ")).toBe(3);
    expect(mapPriority("low")).toBe(4);
  });

  it("defaults unknown or missing priorities to zero", () => {
    expect(mapPriority("None")).toBe(0);
    expect(mapPriority("")).toBe(0);
    expect(mapPriority(undefined)).toBe(0);
    expect(mapPriority(null)).toBe(0);
  });
});

describe("routeTicket", () => {
  it("sends known clients to their project team for lead assignment", () => {
    expect(routeTicket(" Example Client ", clientMap, "triage-team")).toEqual({
      teamId: "team-1",
      projectId: "project-1",
      assignToProjectLead: true,
      useTriageState: false,
    });
  });

  it("sends unknown or missing clients to the triage team", () => {
    for (const name of ["Unknown Client", "", "  ", undefined, null]) {
      expect(routeTicket(name, clientMap, "triage-team")).toEqual({
        teamId: "triage-team",
        projectId: null,
        assignToProjectLead: false,
        useTriageState: true,
      });
    }
  });

  it("matches client names exactly after trimming", () => {
    expect(routeTicket("example client", clientMap, "triage-team").teamId).toBe("triage-team");
  });
});

describe("isAtOrAfterStart", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");

  it("accepts tickets at or after the start and rejects older ones", () => {
    expect(isAtOrAfterStart("2026-01-01T00:00:00.000Z", start)).toBe(true);
    expect(isAtOrAfterStart("2026-01-01T00:00:00.001Z", start)).toBe(true);
    expect(isAtOrAfterStart("2025-12-31T23:59:59.999Z", start)).toBe(false);
  });

  it("rejects missing or invalid dates", () => {
    expect(isAtOrAfterStart(undefined, start)).toBe(false);
    expect(isAtOrAfterStart("", start)).toBe(false);
    expect(isAtOrAfterStart("not-a-date", start)).toBe(false);
    expect(isAtOrAfterStart("2026-01-02T00:00:00.000Z", new Date("invalid"))).toBe(false);
  });
});
