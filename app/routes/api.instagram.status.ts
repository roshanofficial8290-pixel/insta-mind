import type { Route } from "./+types/api.instagram.status";
import { requireAuth } from "~/lib/auth";
import { getAutoReplyStatus } from "~/lib/workspace-store";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

/** Reports Instagram integration state without exposing any secrets. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const denied = await requireAuth(request, context.cloudflare.env);
  if (denied) return denied;
  const env = context.cloudflare.env;
  return json({
    connected: !!(env.IG_ACCESS_TOKEN && env.IG_ACCOUNT_ID),
    webhookReady: !!(env.META_APP_SECRET && env.IG_VERIFY_TOKEN),
    aiReady: !!env.CAMELRUN,
    simulated: import.meta.env.MODE === "development",
    autoReply: await getAutoReplyStatus(env),
  });
}
