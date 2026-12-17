# game-telemetry

Free, privacy-first analytics and bug reports for [@sachinksha](https://github.com/sachinksha)'s browser games ([Spicy Rummy](https://github.com/sachinksha/spicy-rummy), [Ludo](https://github.com/sachinksha/ludo-game), [Star Hop](https://github.com/sachinksha/star-hop)), plus the shared list of projects the games link to.

- **Collector:** one Cloudflare Worker with a D1 (SQLite) database, both on the free plan.
- **Client:** [`client/telemetry.ts`](client/telemetry.ts), one dependency-free file (5 KB minified, 2.5 KB gzipped) that each game copies in. It queues events in localStorage and sends them in batches: every 20 events, every minute, at the end of a game, and with `sendBeacon` when the tab is hidden.
- **Analysis:** SQL in [`queries/`](queries), one file per question, run with Wrangler.

No cookies, no accounts, no IP addresses: the Worker reads the country and region Cloudflare attaches and drops the address. Players can opt out, and browsers that send Global Privacy Control or Do Not Track are never tracked. [docs/schema.md](docs/schema.md) lists every event.

## Endpoints

| | |
|---|---|
| `POST /v1/events` | a batch of events (JSON sent as `text/plain`, so there is no CORS preflight) |
| `POST /v1/reports` | a bug report or idea |
| `GET /v1/stats?app=spicy-rummy` | public totals: games finished, browsers, countries (cached for 6 hours) |
| `GET /v1/projects` | [`src/projects.json`](src/projects.json), the projects the games link to, plus the Support settings |

### Changing the project list

Edit [`src/projects.json`](src/projects.json) (`show: false` hides a project), run `npm run deploy`, then `node scripts/sync-projects.mjs`. Each game shows a built-in copy first, so the list appears even offline or behind an ad blocker, then refreshes it from `/v1/projects`. The deploy updates the live games straight away; the script keeps their built-in copies current for the next release of each game.

The same file holds the author's home page (`author.home`, the games' "About Sachin" link), each project's page on sachinkiranshah.com (`page`, empty if there is none) and the settings of the games' Support sheet (`support`: UPI ID, the name UPI apps show, the QR code's address and the Ko-fi page name). Changing a UPI ID or Ko-fi name is a deploy here, not a release of each game. An empty `upiId` or `kofi` hides that option; both empty hide Support. Play Store builds hide it anyway (`VITE_HIDE_SUPPORT=1`).

## Set up (once)

1. A free [Cloudflare account](https://dash.cloudflare.com/sign-up), then `npx wrangler login`.
2. `npx wrangler d1 create game-telemetry` and paste the `database_id` it prints into `wrangler.toml`.
3. `npm run db:migrate` creates the tables.
4. `npm run deploy` prints the Worker's address, like `https://game-telemetry.<you>.workers.dev`. Each game's `DEFAULT_ENDPOINT` (or `VITE_TELEMETRY_URL`) points there.
5. For deploys on every push, add a repository secret `CLOUDFLARE_API_TOKEN` (Cloudflare dashboard → My Profile → API Tokens → "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`.

## Analyse

**From the terminal** (Wrangler signed in with `npx wrangler login`):

```sh
npm run query -- queries/01-players.sql      # any file in queries/
npm run db:export -- backup.sql              # whole database, for sqlite3 or DuckDB on your machine
npx wrangler d1 execute game-telemetry --remote --command "SELECT type, COUNT(*) FROM events GROUP BY type"
```

**In the browser:** Cloudflare dashboard → Storage & Databases → D1 → `game-telemetry` → Console. Paste any file from `queries/`.

| Question | Query |
|---|---|
| How many people play? | `01-players.sql` |
| Where are they from? | `02-countries.sql` |
| Which devices? | `03-devices.sql` |
| Which setups, solo or online, which bots? | `04-setups.sql` |
| Are games finished, and how long do they take? | `05-completion.sql` |
| Who wins rummy deals, and how often do easy and hard bots win? | `06-winners.sql` |
| Where do players stop? | `07-where-players-stop.sql` |
| Which errors, how widely? | `08-errors.sql` |
| Which bug reports to fix first? | `09-reports.sql` |
| Where do players come from, which links do they follow? | `10-traffic.sql` |
| Who wins Ludo and Star Hop games, by bot style? | `11-board-game-winners.sql` |
| Do players come back, and does a new release change that? | `12-return-rate.sql` |

When comparing releases, filter or group by `app_version`. For bot win rates, split by `botVersion`.

### Errors and bug reports

- **Errors** are caught automatically: uncaught errors and rejected promises, each kind once and at most five a session, with a `fingerprint` so the same bug from many players groups together. Spicy Rummy also sends `bot_error` when the engine rejects a bot's move. `08-errors.sql` sorts them by how many sessions they touched: fix the widest first, and check `app_version` to see whether a release fixed one.
- **Bug reports** come from each game's "Report a problem" link: a category, the player's message, an optional contact, and context (device, the last 30 events, recent errors, and the game itself unless the player unticks it). `09-reports.sql` lists them most urgent first: `blocked` (couldn't keep playing), then `wrong`, then `idea`, newest first. Mark one done with `UPDATE reports SET status = 'fixed' WHERE id = …`.
- **Replaying a reported game:** Spicy Rummy's record pastes into the game's "Load a game record" box. Ludo and Star Hop records are the starting state plus every action; `replay(initial, actions)` in the game's `src/game/history.ts` rebuilds the exact position (for example in a test that reproduces the bug).
- If a report can't reach the collector, the game offers a prefilled GitHub issue instead.

### Keeping and deleting data

A nightly job deletes events and reports older than 24 months (`KEEP_MONTHS` in `src/worker.ts`; the games' privacy policies state it, so change them together). When a player asks for their data to be deleted, they send the ID shown under **Privacy** in the game (Ludo shows it), or a report number, whose row has the `install_id`:

```sql
DELETE FROM events WHERE install_id = '…';
DELETE FROM reports WHERE install_id = '…';
```

## Free-plan limits

As of December 2026: Workers 100,000 requests a day; D1 5 GB, 5 million rows read and 100,000 rows written a day. One session is about 10 rows in one or two requests, so about 10,000 sessions a day fit. Past that, raise `flushAt` or sample sessions in the client.

## Develop

```sh
npm install
npm test           # Worker against real SQLite, the client in jsdom, and every saved query
npm run typecheck
npm run dev        # local Worker; needs `npm install-scripts approve workerd` once
```

## Versions

Each release has a version number (`version` in package.json) and a git tag like `v1.2.0`. Every push to `main` still deploys; the commit tells those deploys apart, and the version names the releases worth naming.

- **Patch** (1.0.**1**): fixes only.
- **Minor** (1.**1**.0): something new or changed that the games or whoever runs the queries would notice.
- **Major** (**2**.0.0): the events API or the database changes in a way older game builds or saved queries can't follow.

To release, with everything committed: `npm version patch` (or `minor`, `major`) updates package.json, commits and tags it; then `git push --follow-tags`. Pushing a tag on its own never deploys.

## Support

If this is useful to you, you can [support the developer on Ko-fi](https://ko-fi.com/sachinkiranshah). It's entirely optional and doesn't unlock anything.

## License

GPL-3.0-or-later
