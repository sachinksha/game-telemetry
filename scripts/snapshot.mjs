// Runs every saved query against the live D1 database and writes all the rows to one JSON file,
// so the whole picture can be read at once (by you, or by Claude for a "how are my games doing" summary):
//   npm run snapshot                 # writes snapshot.json
//   npm run snapshot -- out.json
// Same query handling as query.mjs: comments stripped, text sent with --command.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'snapshot.json';
const dir = new URL('../queries/', import.meta.url).pathname;

const run = (sql) => {
  const text = execFileSync('npx', ['wrangler', 'd1', 'execute', 'game-telemetry', '--remote', '--json', '--command', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(text.slice(text.indexOf('[')))[0]?.results ?? [];
};

const snapshot = { taken_at: new Date().toISOString(), queries: {} };
for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  const raw = readFileSync(join(dir, file), 'utf8');
  const question = raw.split('\n').filter((l) => l.startsWith('--')).map((l) => l.replace(/^--\s?/, '')).join(' ');
  const sql = raw
    .split('\n')
    .map((line) => line.replace(/--.*$/, '').trimEnd())
    .filter(Boolean)
    .join('\n')
    .replace(/;\s*$/, '');
  try {
    snapshot.queries[file] = { question, rows: run(sql) };
  } catch (e) {
    snapshot.queries[file] = { question, error: String(e.message ?? e) };
  }
  console.error(`${file}: ${snapshot.queries[file].rows?.length ?? 'failed'}`);
}
writeFileSync(out, JSON.stringify(snapshot, null, 2));
console.error(`Wrote ${out}`);
