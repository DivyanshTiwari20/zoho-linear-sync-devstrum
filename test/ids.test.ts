import { describe, expect, it } from "vitest";
import { deterministicUuid, threadCommentId, ticketIssueId } from "../src/ids";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("deterministic IDs", () => {
  it("formats the SHA-256 ticket input as a UUID v4", async () => {
    await expect(ticketIssueId("org1", "t1")).resolves.toBe(
      "c8ae3250-54a7-4311-a196-aa7a83daf6ea",
    );
  });

  it("formats the SHA-256 thread input as a UUID v4", async () => {
    await expect(threadCommentId("org1", "th1")).resolves.toBe(
      "8a2695f9-2786-4878-8f2c-052e2b14785b",
    );
  });

  it("is deterministic and matches the UUID v4 shape", async () => {
    const first = await deterministicUuid("same input");
    const second = await deterministicUuid("same input");
    expect(first).toBe(second);
    expect(first).toMatch(UUID_V4);
    expect(first[14]).toBe("4");
    expect(["8", "9", "a", "b"]).toContain(first[19]);
  });

  it("does not collide across ticket, thread, or organisation inputs", async () => {
    const values = await Promise.all([
      ticketIssueId("org1", "shared"),
      threadCommentId("org1", "shared"),
      ticketIssueId("org2", "shared"),
      ticketIssueId("org1", "other"),
    ]);
    expect(new Set(values).size).toBe(values.length);
  });
});
