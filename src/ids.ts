const encoder = new TextEncoder();

export async function deterministicUuid(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export function ticketIssueId(orgId: string, ticketId: string): Promise<string> {
  return deterministicUuid(`ticket:${orgId}:${ticketId}`);
}

export function threadCommentId(orgId: string, threadId: string): Promise<string> {
  return deterministicUuid(`thread:${orgId}:${threadId}`);
}
