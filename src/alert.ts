export interface FailureCounts {
  processed: number;
  failed: number;
  remaining: number;
}

export interface FailureState {
  count: number;
  alerted: boolean;
}

export interface FailureTracker {
  recordFailure(errorType: string): Promise<FailureState>;
  markAlerted(): Promise<void>;
  resetFailures(): Promise<void>;
}

export interface AlertPayload extends FailureCounts {
  failedRuns: number;
  errorType: string;
}

export type AlertFetch = (input: string, init?: RequestInit) => Promise<Response>;

export const FAILURE_ALERT_THRESHOLD = 5;

export function formatAlertText(payload: AlertPayload): string {
  return [
    "zoho-linear-sync failure alert:",
    `failedRuns=${payload.failedRuns}`,
    `processed=${payload.processed}`,
    `failed=${payload.failed}`,
    `remaining=${payload.remaining}`,
    `errorType=${payload.errorType}`,
  ].join(" ");
}

export async function sendFailureAlert(
  webhookUrl: string | undefined,
  payload: AlertPayload,
  fetchImpl: AlertFetch = (input, init) => fetch(input, init),
): Promise<boolean> {
  if (webhookUrl === undefined || webhookUrl.trim() === "") {
    return false;
  }
  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: formatAlertText(payload) }),
    });
    if (!response.ok) {
      console.error(`zoho-linear-sync alert webhook returned ${response.status}`);
    }
    return response.ok;
  } catch {
    console.error("zoho-linear-sync alert webhook request failed");
    return false;
  }
}

export async function handleRunFailure(
  tracker: FailureTracker,
  webhookUrl: string | undefined,
  errorType: string,
  counts: FailureCounts,
  fetchImpl: AlertFetch = (input, init) => fetch(input, init),
): Promise<void> {
  const state = await tracker.recordFailure(errorType);
  if (state.count < FAILURE_ALERT_THRESHOLD || state.alerted) {
    return;
  }
  const sent = await sendFailureAlert(
    webhookUrl,
    {
      failedRuns: state.count,
      processed: counts.processed,
      failed: counts.failed,
      remaining: counts.remaining,
      errorType,
    },
    fetchImpl,
  );
  if (sent) {
    await tracker.markAlerted();
  }
}

export async function handleRunSuccess(tracker: FailureTracker): Promise<void> {
  await tracker.resetFailures();
}
