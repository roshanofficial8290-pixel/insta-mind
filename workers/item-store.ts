import { DurableObject } from "cloudflare:workers";
import {
  generateDraftReply,
  isPermanentAutoReplyError,
  planDueAt,
  retryDelayMs,
  sendInstagramMessage,
  sleepDelayMs,
  splitReply,
  type AutoReplyStatus,
} from "./auto-reply";
import { defaultState, sanitizeState, type WorkspaceState } from "./state";

export interface ItemStoreEnv {
  CAMELRUN?: Fetcher;
  IG_ACCESS_TOKEN?: string;
  IG_ACCOUNT_ID?: string;
}

export type AppendMessageInput = {
  direction: "in" | "out";
  igId: string;
  contactId?: string;
  name?: string;
  text: string;
  time: number;
};

export type ScheduleReplyInput = {
  contactId: string;
  igId: string;
  incoming: string;
  eventKey?: string;
  delayMs: number;
};

type QueueRow = {
  id: string;
  contact_id: string;
  ig_id: string;
  incoming: string;
  attempts: number;
  last_error: string | null;
};

type StatusRow = { processed?: number; last_error?: string | null };

const MAX_QUEUE = 100;
const KEEP_EVENTS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;

export class ItemStore extends DurableObject<ItemStoreEnv> {
  constructor(ctx: DurableObjectState, env: ItemStoreEnv) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS workspace_state (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS reply_queue (
        id TEXT PRIMARY KEY,
        contact_id TEXT NOT NULL,
        ig_id TEXT NOT NULL,
        incoming TEXT NOT NULL,
        event_key TEXT,
        due_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS processed_events (
        event_key TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS reply_stats (
        id TEXT PRIMARY KEY,
        processed INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      )
    `);
  }

  getState(): WorkspaceState {
    const row = this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM workspace_state WHERE id = ?", "default")
      .toArray()[0];
    if (!row) return structuredClone(defaultState);
    try {
      return sanitizeState(JSON.parse(row.data));
    } catch {
      return structuredClone(defaultState);
    }
  }

  saveState(input: unknown): WorkspaceState {
    const state = sanitizeState(input);
    this.persist(state);
    return state;
  }

  appendMessage(input: AppendMessageInput): WorkspaceState {
    const state = this.getState();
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
    return this.saveState(state);
  }

  scheduleReply(input: ScheduleReplyInput): "queued" | "duplicate" | "ignored" {
    const state = this.getState();
    const contact = state.contacts.find((c) => c.id === input.contactId) ?? state.contacts.find((c) => c.igId === input.igId);
    if (!state.config.master || !contact?.ai || !contact.igId) return "ignored";

    const eventKey = input.eventKey?.trim().slice(0, 200) || "";
    if (eventKey) {
      const seen = this.ctx.storage.sql
        .exec<{ event_key: string }>("SELECT event_key FROM processed_events WHERE event_key = ?", eventKey)
        .toArray().length > 0;
      if (seen) return "duplicate";
      this.ctx.storage.sql.exec("INSERT INTO processed_events (event_key, created_at) VALUES (?, ?)", eventKey, Date.now());
      this.ctx.storage.sql.exec("DELETE FROM processed_events WHERE created_at < ?", Date.now() - KEEP_EVENTS_MS);
    }

    const queued = this.ctx.storage.sql
      .exec<{ count: number }>("SELECT COUNT(*) AS count FROM reply_queue")
      .toArray()[0]?.count ?? 0;
    if (queued >= MAX_QUEUE) return "ignored";

    const id = eventKey ? `evt:${eventKey}` : crypto.randomUUID();
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO reply_queue (id, contact_id, ig_id, incoming, event_key, due_at, attempts, last_error)
       VALUES (?, ?, ?, ?, ?, ?, 0, NULL)`,
      id,
      contact.id,
      input.igId,
      input.incoming.slice(0, 2000),
      eventKey || null,
      planDueAt(state.config, input.delayMs),
    );
    this.armNext();
    return "queued";
  }

  async alarm(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<QueueRow>("SELECT * FROM reply_queue WHERE due_at <= ? ORDER BY due_at LIMIT 10", Date.now())
      .toArray();
    for (const row of rows) {
      try {
        await this.processQueuedReply(row);
      } catch (e) {
        console.error("Auto-reply job failed", e);
        this.failQueuedReply(row, e);
      }
    }
    this.armNext();
  }

  getAutoReplyStatus(): AutoReplyStatus {
    const state = this.getState();
    const queue = this.ctx.storage.sql
      .exec<{ count: number; next_due: number | null }>("SELECT COUNT(*) AS count, MIN(due_at) AS next_due FROM reply_queue")
      .toArray()[0];
    const stats = this.ctx.storage.sql
      .exec<StatusRow>("SELECT processed, last_error FROM reply_stats WHERE id = ?", "default")
      .toArray()[0];
    return {
      enabled: state.config.master && state.contacts.some((c) => c.ai && !!c.igId),
      queued: queue?.count ?? 0,
      nextDueAt: typeof queue?.next_due === "number" ? queue.next_due : null,
      lastError: stats?.last_error || null,
      processed: stats?.processed ?? 0,
    };
  }

  private async processQueuedReply(row: QueueRow): Promise<void> {
    const state = this.getState();
    const contact = state.contacts.find((c) => c.id === row.contact_id);
    if (!state.config.master || !contact?.ai || !contact.igId) {
      this.deleteQueuedReply(row.id);
      return;
    }

    const sleeping = sleepDelayMs(state.config);
    if (sleeping > 0) {
      this.ctx.storage.sql.exec("UPDATE reply_queue SET due_at = ?, last_error = NULL WHERE id = ?", Date.now() + sleeping, row.id);
      return;
    }

    const history = contact.messages
      .slice(-Math.max(1, state.config.memory))
      .map((m) => `${m.sender}: ${m.text}`);
    const reply = await generateDraftReply(
      this.env,
      { message: row.incoming, persona: contact.persona, samples: contact.samples, history },
      false,
    );

    for (const part of splitReply(reply, state.config.split)) {
      await sendInstagramMessage(this.env, contact.igId, part, false);
      this.appendMessage({ direction: "out", igId: contact.igId, contactId: contact.id, text: part, time: Date.now() });
    }

    this.deleteQueuedReply(row.id);
    this.ctx.storage.sql.exec(
      `INSERT INTO reply_stats (id, processed, last_error) VALUES (?, 1, NULL)
       ON CONFLICT(id) DO UPDATE SET processed = reply_stats.processed + 1, last_error = NULL`,
      "default",
    );
  }

  private failQueuedReply(row: QueueRow, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = row.attempts + 1;
    if (isPermanentAutoReplyError(error) || attempts >= MAX_ATTEMPTS) {
      this.deleteQueuedReply(row.id);
    } else {
      this.ctx.storage.sql.exec(
        "UPDATE reply_queue SET attempts = ?, due_at = ?, last_error = ? WHERE id = ?",
        attempts,
        Date.now() + retryDelayMs(attempts),
        message.slice(0, 500),
        row.id,
      );
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO reply_stats (id, processed, last_error) VALUES (?, 0, ?)
       ON CONFLICT(id) DO UPDATE SET last_error = excluded.last_error`,
      "default",
      message.slice(0, 500),
    );
  }

  private deleteQueuedReply(id: string): void {
    this.ctx.storage.sql.exec("DELETE FROM reply_queue WHERE id = ?", id);
  }

  private armNext(): void {
    const next = this.ctx.storage.sql
      .exec<{ due: number | null }>("SELECT MIN(due_at) AS due FROM reply_queue")
      .toArray()[0]?.due;
    if (typeof next === "number") this.ctx.storage.setAlarm(next);
    else this.ctx.storage.deleteAlarm();
  }

  private persist(state: WorkspaceState): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO workspace_state (id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      "default",
      JSON.stringify(state),
      state.updatedAt,
    );
  }
}
