import { ConfigError, parseConfig } from "./config";
import type { Env } from "./types";

export { SyncInbox } from "./inbox";

const RUN_URL = "https://sync-inbox/run";

export async function handleScheduled(env: Env): Promise<void> {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`zoho-linear-sync config error: ${error.message}`);
    } else {
      console.error("zoho-linear-sync config error");
    }
    return;
  }

  const id = env.SYNC_INBOX.idFromName("default");
  const response = await env.SYNC_INBOX.get(id).fetch(RUN_URL, { method: "POST" });
  if (!response.ok) {
    console.error(`zoho-linear-sync run returned ${response.status}`);
  }
}

export function handleFetch(): Response {
  return new Response("Not found", { status: 404 });
}

const worker = {
  fetch(): Response {
    return handleFetch();
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await handleScheduled(env);
  },
} satisfies ExportedHandler<Env>;

export default worker;
