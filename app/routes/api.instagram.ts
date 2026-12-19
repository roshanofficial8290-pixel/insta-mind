import type { Route } from "./+types/api.instagram";
import { appendMessage, scheduleAutoReply } from "~/lib/workspace-store";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

type MessagingEvent = {
  id?: string;
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { id?: string; text?: string; is_echo?: boolean; attachments?: Array<{ type?: string }> };
};

/** GET: Meta webhook verification challenge. */
export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = context.cloudflare.env.IG_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && token === expected && challenge) {
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
  }
  return json({ error: "Forbidden" }, 403);
}

/** POST: signed messaging events -> saved into the workspace contacts/messages. */
export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;
  const body = await request.text();
  const signature = request.headers.get("x-hub-signature-256") ?? "";
  if (!env.META_APP_SECRET || !(await validSignature(body, signature, env.META_APP_SECRET))) {
    return json({ error: "Invalid signature" }, 403);
  }

  let payload: { entry?: Array<{ messaging?: MessagingEvent[] }> };
  try {
    payload = JSON.parse(body);
  } catch {
    return json({ error: "Invalid payload" }, 400);
  }

  let saved = 0;
  const autoReply = { queued: 0, duplicate: 0, ignored: 0 };
  const savedMessages: Array<{ igId: string; direction: "in" | "out"; text: string }> = [];
  for (const entry of payload?.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      const msg = event.message;
      if (!msg) continue;

      const isEcho = msg.is_echo === true;
      const igId = String((isEcho ? event.recipient?.id : event.sender?.id) ?? "").trim();
      if (!igId) continue;

      let text = typeof msg.text === "string" ? msg.text.trim() : "";
      if (!text && Array.isArray(msg.attachments) && msg.attachments.length) {
        const types = msg.attachments.map((a) => a?.type).filter(Boolean).join(", ");
        text = `[${types || "Attachment"}]`;
      }
      if (!text) continue;

      const direction = isEcho ? "out" : "in";
      const state = await appendMessage(env, {
        direction,
        igId,
        text: text.slice(0, 5000),
        time: typeof event.timestamp === "number" ? event.timestamp : Date.now(),
      });
      saved++;
      savedMessages.push({ igId, direction, text: text.slice(0, 80) });

      if (!isEcho) {
        const contact = state.contacts.find((c) => c.igId === igId);
        const result = await scheduleAutoReply(
          env,
          {
            contactId: contact?.id ?? "",
            igId,
            incoming: text.slice(0, 2000),
            eventKey: eventKeyFor(event, msg, igId, text),
          },
          state.config.delay * 1000,
        );
        autoReply[result]++;
      }
    }
  }

  return json({ received: true, saved, autoReply, messages: savedMessages });
}

function eventKeyFor(event: MessagingEvent, msg: NonNullable<MessagingEvent["message"]>, igId: string, text: string): string {
  const explicit = String(event.id ?? msg.id ?? "").trim();
  if (explicit) return `${igId}:${explicit}`;
  const stamp = typeof event.timestamp === "number" ? event.timestamp : 0;
  return `${igId}:${stamp}:${hash(text)}`;
}

function hash(value: string): string {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

async function validSignature(body: string, signature: string, secret: string): Promise<boolean> {
  if (!signature.startsWith("sha256=")) return false;
  const expected = signature.slice(7).toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const actual = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function timingSafeEqual(a: string, b: string): boolean {
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
