// Just enough of Cloudflare's D1 API, over Node's built-in SQLite, to run the Worker's real SQL in tests.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

class Statement {
  constructor(
    readonly db: DatabaseSync,
    readonly sql: string,
    readonly args: SQLInputValue[] = [],
  ) {}
  bind(...args: SQLInputValue[]) {
    return new Statement(this.db, this.sql, args);
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: Number(info.changes) }, results: [] };
  }
  async first<T>() {
    return (this.db.prepare(this.sql).get(...this.args) as T | undefined) ?? null;
  }
  async all<T>() {
    return { success: true, meta: {}, results: this.db.prepare(this.sql).all(...this.args) as T[] };
  }
}

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const dir = join(import.meta.dirname, '..', 'migrations');
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, file), 'utf8'));
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    async batch(statements: Statement[]) {
      db.exec('BEGIN');
      try {
        const results = statements.map((s) => s.runSync());
        db.exec('COMMIT');
        return results;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return { d1: d1 as unknown as D1Database, db };
}
