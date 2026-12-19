import type { Route } from "./+types/api.instagram.send";
import { requireAuth } from "~/lib/auth";
import { isDevelopmentMode } from "~/lib/mode";
import { appendMessage, loadState } from "~/lib/workspace-store";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

type SendBody = { contactId?: unknown; igId?: unknown; text?: unknown };

/** Send an Instagram DM via the Graph API, then record it in the workspace. */
export async function action({ request, context }: Route.ActionArgs) {
  const denied = await requireAuth(request, context.cloudflare.env);
  if (denied) return denied;
  if (request.headers.get("sec-fetch-site") !== "same-origin" || !request.headers.get("content-type")?.includes("application/json")) {
    return json({ error: "Same-origin JSON required." }, 403);
  }
  const env = context.cloudflare.env;

  let body: SendBody;
  try {
    body = (await request.json()) as SendBody;
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 2000) return json({ error: "Enter a message (up to 2000 characters)." }, 400);

  const contactId = typeof body.contactId === "string" ? body.contactId : "";
  let igId = typeof body.igId === "string" ? body.igId.trim() : "";
  if (!igId && contactId) {
    const state = await loadState(env);
    igId = state.contacts.find((c) => c.id === contactId)?.igId?.trim() ?? "";
  }
  if (!igId) return json({ error: "This contact is not linked to an Instagram conversation yet." }, 400);

  const token = env.IG_ACCESS_TOKEN;
  const accountId = env.IG_ACCOUNT_ID;
  let sent = false;
  let simulated = false;

  if (token && accountId) {
    try {
      const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(accountId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: { id: igId }, message: { text }, access_token: token }),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 500);
        console.error("Instagram send failed", res.status, detail);
        return json({ error: `Instagram send failed (${res.status}). Check token and permissions.` }, 502);
      }
      sent = true;
    } catch (e) {
      console.error("Instagram send error", e);
      return json({ error: "Could not reach Instagram. Try again." }, 502);
    }
  } else if (isDevelopmentMode()) {
    simulated = true; // local dev without credentials: persist locally so the UI is testable
  } else {
    return json({ error: "Instagram is not connected. Configure IG_ACCESS_TOKEN and IG_ACCOUNT_ID." }, 503);
  }

  const state = await appendMessage(env, {
    direction: "out",
    igId,
    ...(contactId ? { contactId } : {}),
    text,
    time: Date.now(),
  });
  return json({ sent, simulated, state });
}
