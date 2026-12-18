// The collector: one small Cloudflare Worker shared by every game.
//
//   POST /v1/events   a batch of events from the client in client/telemetry.ts
//   POST /v1/reports  a bug report or idea a player sent
//   GET  /v1/stats    public totals per app (games played, players, countries), cached
//   GET  /v1/projects the list of projects the games link to (src/projects.json)
//
// Bodies are JSON sent as text/plain, which keeps them "simple" requests: no CORS preflight, and
// navigator.sendBeacon works. Cloudflare says which country a request comes from; the Worker keeps
// that and never stores the IP address.

import projects from './projects.json';
import { parseBatch, parseReport, type Batch, type Report } from './validate.ts';

export type Env = {
  DB: D1Database;
  /** Comma-separated origins allowed to send, e.g. "https://rummy.sachinkiranshah.com,https://ludo.sachinkiranshah.com". */
  ALLOWED_ORIGINS: string;
  /** Comma-separated app names accepted, e.g. "spicy-rummy,star-hop,ludo". */
  APPS: string;
  /** "1" also accepts http://localhost and http://127.0.0.1 on any port (development). */
  ALLOW_LOCALHOST?: string;
};

type Geo = { country: string | null; region: string | null };

/** How long data is kept. The games' privacy policies state it: change them together. */
export const KEEP_MONTHS = 24;

const MAX_BODY = 256 * 1024;
const STATS_TTL_S = 6 * 60 * 60;

/** Requests per address per minute, per Worker instance. Best effort: it stops a runaway client, not an attack. */
const RATE_LIMIT = 60;
const recent = new Map<string, { minute: number; count: number }>();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handle(request, env, ctx, Date.now);
  },
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const deleted = await deleteOld(env.DB, Date.now());
    if (deleted) console.log(`Deleted ${deleted} rows older than ${KEEP_MONTHS} months`);
  },
} satisfies ExportedHandler<Env>;

/** Deletes events and reports received more than KEEP_MONTHS ago. Returns how many rows went. */
export async function deleteOld(db: D1Database, now: number): Promise<number> {
  const before = new Date(now);
  before.setUTCMonth(before.getUTCMonth() - KEEP_MONTHS);
  const results = await db.batch(['events', 'reports'].map((table) => db.prepare(`DELETE FROM ${table} WHERE received_at < ?`).bind(before.getTime())));
  return results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

export async function handle(request: Request, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, now: () => number): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(origin, env);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  if (request.method === 'GET' && url.pathname === '/v1/projects') {
    return json(projects, 200, { ...cors, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' });
  }
  if (request.method === 'GET' && url.pathname === '/v1/stats') return stats(url, env, ctx, now);
  if (request.method === 'GET' && url.pathname === '/') return new Response('game-telemetry: see https://github.com/sachinksha/game-telemetry\n');

  if (request.method !== 'POST' || (url.pathname !== '/v1/events' && url.pathname !== '/v1/reports')) {
    return json({ error: 'not-found' }, 404, cors);
  }
  if (!originAllowed(origin, env)) return rejected('origin', 403, cors, { origin });
  if (!withinRate(request.headers.get('CF-Connecting-IP') ?? 'unknown', now())) return rejected('rate', 429, cors, { origin });

  const length = Number(request.headers.get('Content-Length') ?? 0);
  if (length > MAX_BODY) return rejected('too-large', 413, cors, { origin, length });
  const text = await request.text();
  if (text.length > MAX_BODY) return rejected('too-large', 413, cors, { origin, length: text.length });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return rejected('json', 400, cors, { origin });
  }
  const apps = list(env.APPS);
  const geo = geoOf(request);

  if (url.pathname === '/v1/events') {
    const parsed = parseBatch(body, apps);
    if (!parsed.ok) return rejected(parsed.error, 400, cors, { origin, path: url.pathname, ...summary(body) });
    const stored = await storeBatch(env.DB, parsed.value, geo, now());
    return json({ ok: true, stored }, 200, cors);
  }

  const parsed = parseReport(body, apps);
  if (!parsed.ok) return rejected(parsed.error, 400, cors, { origin, path: url.pathname, ...summary(body) });
  const id = await storeReport(env.DB, parsed.value, geo, now());
  return json({ ok: true, id }, 200, cors);
}

async function storeBatch(db: D1Database, batch: Batch, geo: Geo, receivedAt: number): Promise<number> {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO events (received_at, app, app_version, build, schema, install_id, session_id, seq, t, type, country, region, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const results = await db.batch(
    batch.events.map((e) =>
      insert.bind(receivedAt, batch.app, batch.appVersion, batch.build, batch.schema, batch.installId, batch.sessionId, e.seq, e.t, e.type, geo.country, geo.region, JSON.stringify(e.data)),
    ),
  );
  return results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

async function storeReport(db: D1Database, report: Report, geo: Geo, receivedAt: number): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO reports (received_at, app, app_version, build, install_id, session_id, country, category, message, contact, context)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(receivedAt, report.app, report.appVersion, report.build, report.installId, report.sessionId, geo.country, report.category, report.message, report.contact, JSON.stringify(report.context))
    .first<{ id: number }>();
  return row?.id ?? 0;
}

/** Public totals for one app, for a "played in N countries" line on a portfolio page. Cached for hours, so cheap. */
async function stats(url: URL, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, now: () => number): Promise<Response> {
  const app = url.searchParams.get('app') ?? '';
  const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': `public, max-age=${STATS_TTL_S}` };
  if (!list(env.APPS).includes(app)) return json({ error: 'app' }, 404, headers);

  const cache = typeof caches === 'undefined' ? null : await caches.open('stats');
  const key = new Request(`https://stats.invalid/${app}`);
  const hit = await cache?.match(key);
  if (hit) return hit;

  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM events WHERE app = ?1 AND type = 'game_end') AS games,
       (SELECT COUNT(DISTINCT install_id) FROM events WHERE app = ?1 AND type = 'session_start') AS players,
       (SELECT COUNT(DISTINCT country) FROM events WHERE app = ?1 AND type = 'session_start' AND country IS NOT NULL) AS countries`,
  )
    .bind(app)
    .first<{ games: number; players: number; countries: number }>();
  const response = json({ app, ...row, at: now() }, 200, headers);
  if (cache) ctx.waitUntil(cache.put(key, response.clone()));
  return response;
}

function geoOf(request: Request): Geo {
  const cf = (request as Request & { cf?: { country?: string; region?: string } }).cf;
  const country = cf?.country ?? request.headers.get('CF-IPCountry');
  return { country: country && country !== 'XX' && country !== 'T1' ? country : null, region: cf?.region ?? null };
}

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const LOCALHOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function originAllowed(origin: string | null, env: Pick<Env, 'ALLOWED_ORIGINS' | 'ALLOW_LOCALHOST'>): boolean {
  if (!origin) return false;
  if (env.ALLOW_LOCALHOST === '1' && LOCALHOST.test(origin)) return true;
  return list(env.ALLOWED_ORIGINS).includes(origin);
}

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  if (!originAllowed(origin, env)) return {};
  return { 'Access-Control-Allow-Origin': origin!, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' };
}

function withinRate(address: string, at: number): boolean {
  const minute = Math.floor(at / 60_000);
  const entry = recent.get(address);
  if (!entry || entry.minute !== minute) {
    if (recent.size > 10_000) recent.clear();
    recent.set(address, { minute, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= RATE_LIMIT;
}

/**
 * Refuse a POST, and say why in the Worker's logs (wrangler tail, or Workers Logs in the dashboard).
 * The browser drops a refused batch for good, so the log line is the only trace of it.
 * It names the app, version and event types, never the event data.
 */
function rejected(error: string, status: number, headers: Record<string, string>, details: Record<string, unknown>): Response {
  console.warn(JSON.stringify({ rejected: error, status, ...details }));
  return json({ error }, status, headers);
}

/** What a refused body was, without its contents. */
function summary(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const b = body as Record<string, unknown>;
  const events = Array.isArray(b.events) ? b.events : [];
  return {
    app: typeof b.app === 'string' ? b.app.slice(0, 40) : undefined,
    appVersion: typeof b.appVersion === 'string' ? b.appVersion.slice(0, 40) : undefined,
    events: events.length,
    types: [...new Set(events.map((e) => (typeof e === 'object' && e && typeof (e as { type?: unknown }).type === 'string' ? (e as { type: string }).type.slice(0, 40) : '?')))].slice(0, 20),
    largest: events.reduce((n: number, e) => Math.max(n, JSON.stringify((e as { data?: unknown })?.data ?? {}).length), 0),
  };
}

function json(value: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
