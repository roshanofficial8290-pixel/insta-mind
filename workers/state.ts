export type Msg = { sender: string; text: string; time: number };
export type Contact = { id: string; name: string; ai: boolean; persona: string; messages: Msg[]; samples: string[]; igId?: string };
export type Config = { master: boolean; delay: number; split: boolean; sleep: boolean; start: string; end: string; memory: number };
export type WorkspaceState = { contacts: Contact[]; config: Config; version: number; updatedAt: string };

export const defaultConfig: Config = {
  master: false,
  delay: 15,
  split: true,
  sleep: true,
  start: "23:00",
  end: "08:00",
  memory: 20,
};

export const defaultState: WorkspaceState = {
  contacts: [],
  config: defaultConfig,
  version: 1,
  updatedAt: new Date(0).toISOString(),
};

function isMsg(v: unknown): v is Msg {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return typeof m.sender === "string" && typeof m.text === "string" && typeof m.time === "number" && Number.isFinite(m.time);
}

function isContact(v: unknown): v is Contact {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    typeof c.name === "string" &&
    typeof c.ai === "boolean" &&
    typeof c.persona === "string" &&
    Array.isArray(c.messages) &&
    c.messages.every(isMsg) &&
    Array.isArray(c.samples) &&
    c.samples.every((s) => typeof s === "string") &&
    (c.igId === undefined || typeof c.igId === "string")
  );
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export function sanitizeState(input: unknown): WorkspaceState {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const rawConfig = raw.config && typeof raw.config === "object" ? (raw.config as Record<string, unknown>) : {};
  const contacts = Array.isArray(raw.contacts)
    ? raw.contacts.filter(isContact).slice(0, 200).map((c) => ({
        id: c.id.slice(0, 100),
        name: c.name.slice(0, 120),
        ai: c.ai,
        persona: c.persona.slice(0, 4000),
        samples: c.samples.slice(-30).map((s) => s.slice(0, 1000)),
        messages: c.messages.slice(-200).map((m) => ({
          sender: m.sender.slice(0, 120),
          text: m.text.slice(0, 5000),
          time: m.time,
        })),
        ...(typeof c.igId === "string" ? { igId: c.igId.slice(0, 100) } : {}),
      }))
    : [];

  const config: Config = {
    master: typeof rawConfig.master === "boolean" ? rawConfig.master : defaultConfig.master,
    delay: clamp(Number(rawConfig.delay ?? defaultConfig.delay) || 0, 0, 3600),
    split: typeof rawConfig.split === "boolean" ? rawConfig.split : defaultConfig.split,
    sleep: typeof rawConfig.sleep === "boolean" ? rawConfig.sleep : defaultConfig.sleep,
    start: typeof rawConfig.start === "string" && /^\d{2}:\d{2}$/.test(rawConfig.start) ? rawConfig.start : defaultConfig.start,
    end: typeof rawConfig.end === "string" && /^\d{2}:\d{2}$/.test(rawConfig.end) ? rawConfig.end : defaultConfig.end,
    memory: clamp(Math.round(Number(rawConfig.memory ?? defaultConfig.memory) || defaultConfig.memory), 1, 100),
  };

  return { contacts, config, version: 1, updatedAt: new Date().toISOString() };
}
