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
  add('a', 'session_start', { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1', touch: true, screen: [390, 844], host: 'spicy-rummy.fly.dev', referrer: null, ref: 'ludo' });
  add('b', 'session_start', { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36', touch: false, screen: [1920, 1080], host: 'spicy-rummy.vercel.app', referrer: 'google.com', ref: null }, 'US');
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

  it.each(readdirSync(dir).filter((f) => f.endsWith('.sql')))('%s runs', (file) => {
    expect(() => run(file)).not.toThrow();
  });

  it('answer the questions they are for', () => {
    expect(run('01-players.sql')[0]).toMatchObject({ sessions: 2, browsers: 2 });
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
