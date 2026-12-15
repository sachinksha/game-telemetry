// Runs a saved query against the live D1 database and prints its rows as a table:
//   npm run query -- queries/01-players.sql
// `wrangler d1 execute --file` reports only a summary (rows read), never the rows, so this
// sends the query text with --command instead. Comments are stripped first: the queries
// keep `--` out of their string literals.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run query -- queries/01-players.sql');
  process.exit(1);
}

const sql = readFileSync(file, 'utf8')
  .split('\n')
  .map((line) => line.replace(/--.*$/, '').trimEnd())
  .filter(Boolean)
  .join('\n')
  .replace(/;\s*$/, '');

const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'game-telemetry', '--remote', '--json', '--command', sql], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
  maxBuffer: 64 * 1024 * 1024,
});
const rows = JSON.parse(out.slice(out.indexOf('[')))[0]?.results ?? [];

if (rows.length === 0) console.log('No rows.');
else console.table(rows);
