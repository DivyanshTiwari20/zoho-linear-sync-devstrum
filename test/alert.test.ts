import { describe, expect, it, vi } from "vitest";
import {
  FAILURE_ALERT_THRESHOLD,
  handleRunFailure,
  handleRunSuccess,
  sendFailureAlert,
} from "../src/alert";
import type { AlertFetch } from "../src/alert";
import { FakeFailureTracker } from "./fakes";

const WEBHOOK = "https://hooks.example.test/services/abc";
const COUNTS = { processed: 2, failed: 1, remaining: 3 };

function recordingFetch(status = 200): { calls: Array<{ url: string; body: string }>; fetchImpl: AlertFetch } {
  const calls: Array<{ url: string; body: string }> = [];
  const fetchImpl: AlertFetch = async (input, init) => {
    calls.push({
      url: input,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response("ack", { status });
  };
  return { calls, fetchImpl };
}

describe("failure alerts", () => {
  it("alerts once when the failure threshold is reached", async () => {
    const tracker = new FakeFailureTracker();
    const { calls, fetchImpl } = recordingFetch();

    for (let run = 1; run < FAILURE_ALERT_THRESHOLD; run += 1) {
      await handleRunFailure(tracker, WEBHOOK, "LinearHttp500", COUNTS, fetchImpl);
    }

    expect(tracker.count).toBe(4);
    expect(calls).toHaveLength(0);
    expect(tracker.alerted).toBe(false);

    await handleRunFailure(tracker, WEBHOOK, "LinearHttp500", COUNTS, fetchImpl);

    expect(tracker.count).toBe(5);
    expect(tracker.alerted).toBe(true);
    expect(tracker.markAlertedCalls).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(WEBHOOK);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      text: "zoho-linear-sync failure alert: failedRuns=5 processed=2 failed=1 remaining=3 errorType=LinearHttp500",
    });

    await handleRunFailure(tracker, WEBHOOK, "LinearHttp500", COUNTS, fetchImpl);
    expect(tracker.count).toBe(6);
    expect(calls).toHaveLength(1);
    expect(tracker.markAlertedCalls).toBe(1);
  });

  it("does not mark alerted when the webhook fails and retries on a later failure", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const tracker = new FakeFailureTracker();
    tracker.count = FAILURE_ALERT_THRESHOLD - 1;
    const failed = recordingFetch(500);

    await handleRunFailure(tracker, WEBHOOK, "DeskTimeout", COUNTS, failed.fetchImpl);

    expect(failed.calls).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(tracker.alerted).toBe(false);
    expect(tracker.markAlertedCalls).toBe(0);

    const recovered = recordingFetch();
    await handleRunFailure(tracker, WEBHOOK, "DeskTimeout", COUNTS, recovered.fetchImpl);
    expect(recovered.calls).toHaveLength(1);
    expect(tracker.alerted).toBe(true);
    expect(tracker.markAlertedCalls).toBe(1);
    errorSpy.mockRestore();
  });

  it("treats a thrown webhook request as unsent", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const tracker = new FakeFailureTracker();
    tracker.count = FAILURE_ALERT_THRESHOLD - 1;
    const fetchImpl: AlertFetch = async () => {
      throw new Error("network down");
    };

    await handleRunFailure(tracker, WEBHOOK, "UnknownError", COUNTS, fetchImpl);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(tracker.alerted).toBe(false);
    expect(tracker.markAlertedCalls).toBe(0);
    errorSpy.mockRestore();
  });

  it("does not alert or fetch when no webhook is configured", async () => {
    const tracker = new FakeFailureTracker();
    tracker.count = FAILURE_ALERT_THRESHOLD - 1;
    let fetched = false;
    const fetchImpl: AlertFetch = async () => {
      fetched = true;
      return new Response("unexpected");
    };

    await handleRunFailure(tracker, undefined, "UnknownError", COUNTS, fetchImpl);

    expect(fetched).toBe(false);
    expect(tracker.alerted).toBe(false);
    expect(await sendFailureAlert("  ", { failedRuns: 5, errorType: "X", ...COUNTS }, fetchImpl)).toBe(
      false,
    );
    expect(fetched).toBe(false);
  });

  it("resets failure and alert state after a successful run", async () => {
    const tracker = new FakeFailureTracker();
    tracker.count = 5;
    tracker.alerted = true;

    await handleRunSuccess(tracker);

    expect(tracker.resetCalls).toBe(1);
    expect(tracker.count).toBe(0);
    expect(tracker.alerted).toBe(false);
  });
});
