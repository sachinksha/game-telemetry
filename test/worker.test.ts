import { describe, expect, it } from 'vitest';
import { deleteOld, handle, originAllowed, type Env } from '../src/worker.ts';
import { fakeD1 } from './fakeD1.ts';

const ORIGIN = 'https://rummy.sachinkiranshah.com';

function setup() {
  const { d1, db } = fakeD1();
  const env: Env = { DB: d1, ALLOWED_ORIGINS: `${ORIGIN},https://other.example`, APPS: 'spicy-rummy,ludo' };
  const ctx = { waitUntil: () => {} };
  let ip = 0;
  const send = (path: string, body: unknown, init: { origin?: string | null; method?: string; country?: string } = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'text/plain', 'CF-Connecting-IP': `10.0.0.${(ip += 1)}` };
    if (init.origin !== null) headers.Origin = init.origin ?? ORIGIN;
    if (init.country) headers['CF-IPCountry'] = init.country;
    const method = init.method ?? 'POST';
    return handle(new Request(`https://t.example${path}`, { method, headers, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : null }), env, ctx, () => 1_000);
  };
  return { db, env, send };
}

const batch = (events: unknown[], extra: Record<string, unknown> = {}) => ({
  schema: 1,
  app: 'spicy-rummy',
  appVersion: '1.0.0',
  build: 'abc1234',
  installId: 'install-0001',
  sessionId: 'session-0001',
  events,
  ...extra,
});

describe('deleteOld', () => {
  it('deletes events and reports older than 24 months and keeps the rest', async () => {
    const { db, env, send } = setup();
    await send('/v1/events', batch([{ seq: 1, t: 1, type: 'old' }, { seq: 2, t: 1, type: 'edge' }]));
    const report = { app: 'ludo', appVersion: '1.0.0', build: 'abc1234', installId: 'install-0001', sessionId: 'session-0001', category: 'idea', message: 'hi', contact: null, context: {} };
    expect((await send('/v1/reports', report)).status).toBe(200);
    const now = Date.UTC(2028, 11, 17);
    db.prepare("UPDATE events SET received_at = ? WHERE type = 'old'").run(Date.UTC(2026, 11, 17) - 1);
    db.prepare("UPDATE events SET received_at = ? WHERE type = 'edge'").run(Date.UTC(2026, 11, 17));
    expect(await deleteOld(env.DB, now)).toBe(2);
    expect(db.prepare('SELECT type FROM events').all()).toEqual([{ type: 'edge' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reports').get()).toEqual({ n: 0 });
  });
});

describe('POST /v1/events', () => {
  it('stores each event with the country and without the address', async () => {
    const { db, send } = setup();
    const response = await send('/v1/events', batch([{ seq: 1, t: 5, type: 'session_start', data: { ua: 'x' } }, { seq: 2, t: 6, type: 'game_start' }]), { country: 'IN' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, stored: 2 });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    const rows = db.prepare('SELECT * FROM events ORDER BY seq').all();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ app: 'spicy-rummy', type: 'session_start', country: 'IN', received_at: 1000, data: '{"ua":"x"}' });
    expect(rows[1]).toMatchObject({ data: '{}' });
    expect(JSON.stringify(rows)).not.toContain('10.0.0');
  });

  it('ignores a resent batch instead of counting it twice', async () => {
    const { db, send } = setup();
    const body = batch([{ seq: 1, t: 5, type: 'game_end' }]);
    await send('/v1/events', body);
    expect(await (await send('/v1/events', body)).json()).toEqual({ ok: true, stored: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM events').get()).toEqual({ n: 1 });
  });

  it('refuses unknown origins, unknown apps and malformed batches', async () => {
    const { send } = setup();
    expect((await send('/v1/events', batch([{ seq: 1, t: 1, type: 'x' }]), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await send('/v1/events', batch([{ seq: 1, t: 1, type: 'x' }]), { origin: null })).status).toBe(403);
    expect(await (await send('/v1/events', batch([{ seq: 1, t: 1, type: 'x' }], { app: 'nope' }))).json()).toEqual({ error: 'app' });
    expect(await (await send('/v1/events', batch([{ seq: 1, t: 1, type: 'x' }], { schema: 99 }))).json()).toEqual({ error: 'schema' });
    expect(await (await send('/v1/events', batch([]))).json()).toEqual({ error: 'events' });
    expect(await (await send('/v1/events', batch([{ seq: 1, t: 1, type: 'Bad Type' }]))).json()).toEqual({ error: 'event-type' });
    expect(await (await send('/v1/events', batch([{ seq: 1, t: 1, type: 'x', data: [1] }]))).json()).toEqual({ error: 'event-data' });
    expect(await (await send('/v1/events', '{not json')).json()).toEqual({ error: 'json' });
  });

  it('accepts localhost only when allowed', () => {
    expect(originAllowed('http://localhost:5173', { ALLOWED_ORIGINS: '' })).toBe(false);
    expect(originAllowed('http://localhost:5173', { ALLOWED_ORIGINS: '', ALLOW_LOCALHOST: '1' })).toBe(true);
    expect(originAllowed('http://localhost.evil.example', { ALLOWED_ORIGINS: '', ALLOW_LOCALHOST: '1' })).toBe(false);
  });
});

describe('POST /v1/reports', () => {
  it('stores a report and returns its id', async () => {
    const { db, send } = setup();
    const body = { ...batch([]), category: 'blocked', message: '  Stuck after declaring  ', contact: '', context: { record: { seed: 's' } } };
    const response = await send('/v1/reports', body, { country: 'GB' });
    expect(await response.json()).toEqual({ ok: true, id: 1 });
    expect(db.prepare('SELECT category, message, contact, country, status, context FROM reports').get()).toEqual({
      category: 'blocked',
      message: 'Stuck after declaring',
      contact: null,
      country: 'GB',
      status: 'new',
      context: '{"record":{"seed":"s"}}',
    });
  });

  it('refuses an unknown category', async () => {
    const { send } = setup();
    expect(await (await send('/v1/reports', { ...batch([]), category: 'rant', message: 'x' })).json()).toEqual({ error: 'category' });
  });
});

describe('GET endpoints', () => {
  it('serves the project list to anyone', async () => {
    const { send } = setup();
    const response = await send('/v1/projects', null, { method: 'GET', origin: 'https://anywhere.example' });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = (await response.json()) as { projects: { id: string }[] };
    expect(body.projects.map((p) => p.id)).toContain('spicy-rummy');
  });

  it('counts games, players and countries', async () => {
    const { send } = setup();
    await send('/v1/events', batch([{ seq: 1, t: 1, type: 'session_start' }, { seq: 2, t: 2, type: 'game_end' }]), { country: 'IN' });
    await send('/v1/events', batch([{ seq: 1, t: 1, type: 'session_start' }], { installId: 'install-0002', sessionId: 'session-0002' }), { country: 'US' });
    const response = await send('/v1/stats?app=spicy-rummy', null, { method: 'GET' });
    expect(await response.json()).toEqual({ app: 'spicy-rummy', games: 1, players: 2, countries: 2, at: 1000 });
    expect((await send('/v1/stats?app=nope', null, { method: 'GET' })).status).toBe(404);
  });

  it('answers a preflight', async () => {
    const { send } = setup();
    const response = await send('/v1/events', null, { method: 'OPTIONS' });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });
});
