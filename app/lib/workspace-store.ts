import type { Env } from "../../workers/app";
import { isDevelopmentMode } from "./mode";
import type { AppendMessageInput } from "../../workers/item-store";
import {
  isPermanentAutoReplyError,
  planDueAt,
  processAutoReply,
  retryDelayMs,
  sleepDelayMs,
  type AutoReplyJob,
  type AutoReplyStatus,
} from "../../workers/auto-reply";
import { defaultState, sanitizeState, type WorkspaceState } from "../../workers/state";

// Cloudflare's local platform proxy cannot run internal Durable Objects,
// so use an in-memory fallback for local development. Production uses the DO.
let fallbackState: WorkspaceState = structuredClone(defaultState);
export const useDurableObject = !isDevelopmentMode();

type FallbackJob = AutoReplyJob & {
  id: string;
  dueAt: number;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

const fallbackQueue = new Map<string, FallbackJob>();
const fallbackEvents = new Set<string>();
const fallbackStats = { processed: 0, lastError: null as string | null };
const MAX_QUEUE = 100;
const MAX_ATTEMPTS = 3;

function getStore(env: Env) {
  if (!useDurableObject || !env.ITEMS) return null;
  try {
    return env.ITEMS.get(env.ITEMS.idFromName("default"));
  } catch {
    return null;
  }
}

export async function loadState(env: Env): Promise<WorkspaceState> {
  const store = getStore(env);
  if (store) {
    try {
      return await store.getState();
    } catch (e) {
      console.error("DO load failed, using in-memory fallback", e);
    }
  }
  return fallbackState;
}

export async function saveState(env: Env, input: unknown): Promise<WorkspaceState> {
  const store = getStore(env);
  if (store) {
    try {
      return await store.saveState(input);
    } catch (e) {
      console.error("DO save failed, using in-memory fallback", e);
    }
  }
  fallbackState = sanitizeState(input);
  return fallbackState;
}

export async function appendMessage(env: Env, input: AppendMessageInput): Promise<WorkspaceState> {
  const store = getStore(env);
  if (store) {
    try {
      return await store.appendMessage(input);
    } catch (e) {
      console.error("DO append failed, using in-memory fallback", e);
    }
  }
  const state = structuredClone(fallbackState);
  let contact = input.contactId ? state.contacts.find((c) => c.id === input.contactId) : undefined;
  if (!contact) contact = state.contacts.find((c) => c.igId === input.igId);
  if (!contact) {
    contact = {
      id: crypto.randomUUID(),
      name: input.name?.trim() || `IG ${input.igId.slice(0, 8)}`,
      ai: false,
      persona: "",
      samples: [],
      messages: [],
      igId: input.igId,
    };
    state.contacts = [contact, ...state.contacts];
  }
  contact.messages = [
    ...contact.messages,
    { sender: input.direction === "out" ? "You" : contact.name, text: input.text, time: input.time },
  ].slice(-200);
  fallbackState = { ...state, updatedAt: new Date().toISOString() };
  return fallbackState;
}

export async function scheduleAutoReply(env: Env, job: AutoReplyJob, delayMs: number): Promise<"queued" | "duplicate" | "ignored"> {
  const store = getStore(env);
  if (store) {
    try {
      return await store.scheduleReply({ ...job, delayMs });
    } catch (e) {
      console.error("DO auto-reply schedule failed, using in-memory fallback", e);
    }
  }

  const state = await loadState(env);
  const contact = state.contacts.find((c) => c.id === job.contactId) ?? state.contacts.find((c) => c.igId === job.igId);
  if (!state.config.master || !contact?.ai || !contact.igId) return "ignored";

  const eventKey = job.eventKey?.trim().slice(0, 200) || "";
  if (eventKey) {
    if (fallbackEvents.has(eventKey)) return "duplicate";
    fallbackEvents.add(eventKey);
  }
  if (fallbackQueue.size >= MAX_QUEUE) return "ignored";

  const id = eventKey || crypto.randomUUID();
  const dueAt = planDueAt(state.config, delayMs);
  const run = () => { void runFallbackJob(env, id); };
  fallbackQueue.set(id, {
    ...job,
    contactId: contact.id,
    igId: contact.igId,
    id,
    dueAt,
    attempts: 0,
    timer: setTimeout(run, Math.max(0, dueAt - Date.now())),
  });
  return "queued";
}

export async function getAutoReplyStatus(env: Env): Promise<AutoReplyStatus> {
  const store = getStore(env);
  if (store) {
    try {
      return await store.getAutoReplyStatus();
    } catch (e) {
      console.error("DO auto-reply status failed, using in-memory fallback", e);
    }
  }
  const state = await loadState(env);
  const jobs = [...fallbackQueue.values()];
  return {
    enabled: state.config.master && state.contacts.some((c) => c.ai && !!c.igId),
    queued: jobs.length,
    nextDueAt: jobs.length ? Math.min(...jobs.map((j) => j.dueAt)) : null,
    lastError: fallbackStats.lastError,
    processed: fallbackStats.processed,
  };
}

async function runFallbackJob(env: Env, id: string): Promise<void> {
  const job = fallbackQueue.get(id);
  if (!job) return;
  try {
    const result = await processAutoReply(
      {
        env,
        loadState: () => loadState(env),
        appendOutgoing: async (igId, contactId, text) => {
          await appendMessage(env, { direction: "out", igId, contactId, text, time: Date.now() });
        },
        allowSimulate: isDevelopmentMode(),
      },
      job,
    );

    if (result === "sleeping") {
      const state = await loadState(env);
      job.dueAt = Date.now() + Math.max(1, sleepDelayMs(state.config));
      job.timer = setTimeout(() => { void runFallbackJob(env, id); }, Math.max(1, job.dueAt - Date.now()));
      fallbackQueue.set(id, job);
      return;
    }

    fallbackQueue.delete(id);
    fallbackStats.processed++;
    fallbackStats.lastError = null;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const attempts = job.attempts + 1;
    fallbackStats.lastError = message.slice(0, 500);
    if (isPermanentAutoReplyError(e) || attempts >= MAX_ATTEMPTS) {
      fallbackQueue.delete(id);
    } else {
      job.attempts = attempts;
      job.dueAt = Date.now() + retryDelayMs(attempts);
      job.timer = setTimeout(() => { void runFallbackJob(env, id); }, Math.max(1, job.dueAt - Date.now()));
      fallbackQueue.set(id, job);
    }
  }
}
