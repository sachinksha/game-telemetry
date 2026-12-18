// Every saved query runs against sample data, so a typo is caught here and not mid-analysis.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeD1 } from './fakeD1.ts';

const dir = join(import.meta.dirname, '..', 'queries');

function sample() {
  const { db } = fakeD1();
  const insert = db.prepare(
    `INSERT INTO events (received_at, app, app_version, build, schema, install_id, session_id, seq, t, type, country, region, data)
     VALUES (?, ?, '1.0.0', 'abc1234', 1, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  );
  let seq = 0;
  const add = (session: string, type: string, data: object, country = 'IN', app = 'spicy-rummy') => {
    seq += 1;
    insert.run(Date.now(), app, `install-${session}`, `session-${session}`, seq, seq, type, country, JSON.stringify(data));
  };
  add('a', 'session_start', { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1', touch: true, screen: [390, 844], host: 'rummy.sachinkiranshah.com', referrer: null, ref: 'ludo' });
  add('b', 'session_start', { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36', touch: false, screen: [1920, 1080], host: 'spicy-rummy.vercel.app', referrer: 'google.com', ref: null }, 'US');
  add('c', 'session_start', { ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) Chrome/140.0 Mobile Safari/537.36', touch: true, screen: [412, 915], host: 'localhost', referrer: null, ref: null });
  const start = { mode: 'bots', players: 3, deals: 3, bots: [null, 'easy', 'hard'], botVersion: 1, resumed: false, seat: 0 };
  add('a', 'game_start', { ...start, gameId: 'g1' });
  add('a', 'deal_end', { gameId: 'g1', dealIndex: 0, attempt: 0, counted: true, winner: 0, seat: 0 });
  add('a', 'deal_end', { gameId: 'g1', dealIndex: 1, attempt: 0, counted: true, winner: 2, seat: 0 });
  add('a', 'game_end', { gameId: 'g1', winners: [0], durationMs: 600_000 });
  add('b', 'game_start', { ...start, gameId: 'g2' });
  add('b', 'app_hidden', { screen: 'game', gameId: 'g2', dealIndex: 1, phase: 'turn' });
  add('b', 'game_start', { ...start, gameId: 'g3' });
  add('b', 'game_leave', { gameId: 'g3', dealIndex: 0, phase: 'turn' });
  add('b', 'error', { fingerprint: 'f1', message: 'x is undefined' });
  add('b', 'link_click', { target: 'ludo', place: 'more-projects' });
  // Ludo: a bot won one game; a person won another, reported by both devices of an online game; one ended early.
  const ludo = (session: string, type: string, data: object) => add(session, type, data, 'IN', 'ludo');
  const board = { players: 2, humans: 1, bots: [null, 'hunter'], botVersion: 1, resumed: false };
  ludo('c', 'game_start', { ...board, gameId: 'l1', mode: 'bots' });
  ludo('c', 'game_end', { gameId: 'l1', winners: [1, 0], winnerKinds: ['hunter', 'person'], early: false });
  ludo('c', 'game_start', { ...board, gameId: 'o1', mode: 'online' });
  ludo('d', 'game_start', { ...board, gameId: 'o1', mode: 'online' });
  ludo('c', 'game_end', { gameId: 'o1', winners: [0, 1], winnerKinds: ['person', 'hunter'], early: false });
  ludo('d', 'game_end', { gameId: 'o1', winners: [0, 1], winnerKinds: ['person', 'hunter'], early: false });
  ludo('c', 'game_start', { ...board, gameId: 'l2', mode: 'bots' });
  ludo('c', 'game_end', { gameId: 'l2', winners: [0, 1], winnerKinds: ['person', 'hunter'], early: true });
  db.prepare(`INSERT INTO reports (received_at, app, app_version, build, install_id, session_id, category, message, context) VALUES (1, 'spicy-rummy', '1.0.0', 'abc', 'i', 's', 'blocked', 'Stuck', '{"record":{}}')`).run();
  return db;
}

describe('saved queries', () => {
  const db = sample();
  const run = (file: string) => db.prepare(readFileSync(join(dir, file), 'utf8').replace(/;\s*(--[^\n]*\n?\s*)*$/, '')).all() as Record<string, unknown>[];

  // scripts/query.mjs strips `--` comments line by line, so a `--` inside a string would break a query.
  it.each(readdirSync(dir).filter((f) => f.endsWith('.sql')))('%s keeps -- out of its strings', (file) => {
    expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(/'[^'\n]*--[^'\n]*'/);
  });

  it.each(readdirSync(dir).filter((f) => f.endsWith('.sql')))('%s runs', (file) => {
    expect(() => run(file)).not.toThrow();
  });

  it('answer the questions they are for', () => {
    expect(run('01-players.sql').map((r) => [r.platform, r.sessions])).toEqual(expect.arrayContaining([['web', 2], ['android', 1]]));
    expect(run('10-traffic.sql').filter((r) => r.kind === 'arrival').map((r) => r.host).sort()).toEqual(['android', 'rummy.sachinkiranshah.com', 'spicy-rummy.vercel.app']);
    expect(run('03-devices.sql').map((r) => [r.os, r.device])).toEqual(expect.arrayContaining([['iOS', 'phone'], ['Windows', 'desktop']]));
    expect(run('05-completion.sql')[0]).toMatchObject({ games: 3, finished: 1, left: 1, unfinished: 1, avg_minutes_when_finished: 10 });
    expect(run('06-winners.sql').map((r) => [r.winner_kind, r.deals_won])).toEqual(expect.arrayContaining([['person', 1], ['hard', 1]]));
    expect(run('07-where-players-stop.sql').map((r) => r.how).sort()).toEqual(['app_hidden', 'game_leave']);
    expect(run('08-errors.sql')[0]).toMatchObject({ fingerprint: 'f1', sessions: 1 });
    expect(run('11-board-game-winners.sql').map((r) => [r.mode, r.winner_kind, r.games_won])).toEqual([
      ['bots', 'hunter', 1],
      ['online', 'person', 1],
    ]);
    expect(run('09-reports.sql')[0]).toMatchObject({ category: 'blocked', has_record: 1 });
  });
});

describe('12-return-rate.sql', () => {
  // Visits spread over days, which the shared sample (all "now") can't show.
  const { db } = fakeD1();
  const insert = db.prepare(
    `INSERT INTO events (received_at, app, app_version, build, schema, install_id, session_id, seq, t, type, country, region, data)
     VALUES (?, 'star-hop', ?, 'abc1234', 1, ?, ?, 1, 1, ?, 'IN', NULL, '{}')`,
  );
  const DAY = 86_400_000;
  const start = Date.UTC(2026, 10, 2, 12); // Monday 2 Nov 2026, long enough ago for a full week
  const visit = (browser: string, day: number, type = 'session_start', version = '1.0.0') =>
    insert.run(start + day * DAY, version, browser, `${browser}-${day}-${type}`, type);

  visit('a', 0); visit('a', 0, 'game_start'); // a: plays on day 0, comes back and plays again on day 3
  visit('a', 3); visit('a', 3, 'game_start');
  visit('b', 1); visit('b', 20);               // b: comes back, but only after 19 days, and doesn't play
  visit('c', 2);                                // c: never comes back
  visit('d', 0, 'session_start', '1.1.0');      // d: first saw the next release, came back next day
  visit('d', 1, 'session_start', '1.1.0');

  const rows = db.prepare(readFileSync(join(dir, '12-return-rate.sql'), 'utf8').replace(/;\s*(--[^\n]*\n?\s*)*$/, '')).all() as Record<string, unknown>[];

  it('counts, per first week and version, who came back, played again, or came back within a week', () => {
    expect(rows).toEqual([
      { app: 'star-hop', first_week: '2026-11-02', first_version: '1.0.0', new_browsers: 3, came_back: 2, came_back_pct: 66.7,
        played_again: 1, with_full_week: 3, back_within_7_days: 1, back_within_7_days_pct: 33.3 },
      { app: 'star-hop', first_week: '2026-11-02', first_version: '1.1.0', new_browsers: 1, came_back: 1, came_back_pct: 100,
        played_again: 0, with_full_week: 1, back_within_7_days: 1, back_within_7_days_pct: 100 },
    ]);
  });
});

