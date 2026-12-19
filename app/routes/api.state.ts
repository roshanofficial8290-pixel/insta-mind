import type { Route } from "./+types/api.state";
import { requireAuth } from "~/lib/auth";
import { loadState, saveState } from "~/lib/workspace-store";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const denied = await requireAuth(request, context.cloudflare.env);
  if (denied) return denied;
  try {
    return json(await loadState(context.cloudflare.env));
  } catch (e) {
    console.error("State load failed", e);
    return json({ error: "Could not load workspace state." }, 500);
  }
}

export async function action({ request, context }: Route.ActionArgs) {
  const denied = await requireAuth(request, context.cloudflare.env);
  if (denied) return denied;
  if (request.headers.get("sec-fetch-site") !== "same-origin" || !request.headers.get("content-type")?.includes("application/json")) {
    return json({ error: "Same-origin JSON required." }, 403);
  }
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 2_000_000) return json({ error: "Request too large." }, 413);
  try {
    const body = (await request.json()) as unknown;
    return json(await saveState(context.cloudflare.env, body));
  } catch (e) {
    console.error("State save failed", e);
    return json({ error: "Could not save workspace state." }, 500);
  }
}
