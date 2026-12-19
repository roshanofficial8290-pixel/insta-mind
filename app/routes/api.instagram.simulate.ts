import type { Route } from "./+types/api.instagram.simulate";
import { requireAuth } from "~/lib/auth";
import { isDevelopmentMode } from "~/lib/mode";
import { appendMessage, scheduleAutoReply } from "~/lib/workspace-store";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

/** Dev-only: simulate an incoming Instagram message to test the webhook path. */
export async function action({ request, context }: Route.ActionArgs) {
  const denied = await requireAuth(request, context.cloudflare.env);
  if (denied) return denied;
  if (!isDevelopmentMode()) return json({ error: "Not found" }, 404);
  if (request.headers.get("sec-fetch-site") !== "same-origin" || !request.headers.get("content-type")?.includes("application/json")) {
    return json({ error: "Same-origin JSON required." }, 403);
  }
  let body: { igId?: unknown; text?: unknown; name?: unknown; eventKey?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }
  const igId = typeof body.igId === "string" ? body.igId.trim() : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!igId || !text) return json({ error: "igId and text are required." }, 400);

  const state = await appendMessage(context.cloudflare.env, {
    direction: "in",
    igId,
    ...(typeof body.name === "string" ? { name: body.name } : {}),
    text: text.slice(0, 5000),
    time: Date.now(),
  });
  const contact = state.contacts.find((c) => c.igId === igId);
  const autoReply = await scheduleAutoReply(
    context.cloudflare.env,
    {
      contactId: contact?.id ?? "",
      igId,
      incoming: text.slice(0, 2000),
      ...(typeof body.eventKey === "string" ? { eventKey: body.eventKey } : {}),
    },
    state.config.delay * 1000,
  );
  return json({ saved: true, autoReply, state });
}
