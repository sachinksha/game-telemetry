// Checks what clients send before anything is stored. Deliberately loose about the contents of
// `data` (each game decides its own events) and strict about size and the envelope.

export const SCHEMA_VERSIONS = [1] as const;

export type Event = { seq: number; t: number; type: string; data: Record<string, unknown> };

export type Batch = {
  schema: number;
  app: string;
  appVersion: string;
  build: string;
  installId: string;
  sessionId: string;
  events: Event[];
};

export type Report = {
  app: string;
  appVersion: string;
  build: string;
  installId: string;
  sessionId: string;
  category: 'blocked' | 'wrong' | 'idea';
  message: string;
  contact: string | null;
  context: Record<string, unknown>;
};

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_EVENTS = 100;
const MAX_DATA = 96 * 1024; // a full game record fits
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const TYPE = /^[a-z][a-z0-9_]{0,39}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
const CATEGORIES = ['blocked', 'wrong', 'idea'] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

function envelope(body: unknown, apps: readonly string[]): Parsed<Omit<Batch, 'schema' | 'events'>> {
  if (!isObject(body)) return { ok: false, error: 'body' };
  const { app, appVersion, build, installId, sessionId } = body;
  if (typeof app !== 'string' || !apps.includes(app)) return { ok: false, error: 'app' };
  if (typeof appVersion !== 'string' || !VERSION.test(appVersion)) return { ok: false, error: 'appVersion' };
  if (typeof build !== 'string' || !VERSION.test(build)) return { ok: false, error: 'build' };
  if (typeof installId !== 'string' || !ID.test(installId)) return { ok: false, error: 'installId' };
  if (typeof sessionId !== 'string' || !ID.test(sessionId)) return { ok: false, error: 'sessionId' };
  return { ok: true, value: { app, appVersion, build, installId, sessionId } };
}

export function parseBatch(body: unknown, apps: readonly string[]): Parsed<Batch> {
  const head = envelope(body, apps);
  if (!head.ok) return head;
  const { schema, events } = body as Record<string, unknown>;
  if (!SCHEMA_VERSIONS.includes(schema as 1)) return { ok: false, error: 'schema' };
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS) return { ok: false, error: 'events' };

  const out: Event[] = [];
  for (const e of events) {
    if (!isObject(e)) return { ok: false, error: 'event' };
    const { seq, t, type, data = {} } = e;
    if (!isInt(seq) || seq < 0 || !isInt(t) || t < 0) return { ok: false, error: 'event-seq' };
    if (typeof type !== 'string' || !TYPE.test(type)) return { ok: false, error: 'event-type' };
    if (!isObject(data) || JSON.stringify(data).length > MAX_DATA) return { ok: false, error: 'event-data' };
    out.push({ seq, t, type, data });
  }
  return { ok: true, value: { ...head.value, schema: schema as number, events: out } };
}

export function parseReport(body: unknown, apps: readonly string[]): Parsed<Report> {
  const head = envelope(body, apps);
  if (!head.ok) return head;
  const { category, message, contact = null, context = {} } = body as Record<string, unknown>;
  if (!CATEGORIES.includes(category as Report['category'])) return { ok: false, error: 'category' };
  if (typeof message !== 'string' || message.length > 4000) return { ok: false, error: 'message' };
  if (contact !== null && (typeof contact !== 'string' || contact.length > 200)) return { ok: false, error: 'contact' };
  if (!isObject(context) || JSON.stringify(context).length > 160 * 1024) return { ok: false, error: 'context' };
  return {
    ok: true,
    value: { ...head.value, category: category as Report['category'], message: message.trim(), contact: (contact as string | null)?.trim() || null, context },
  };
}
