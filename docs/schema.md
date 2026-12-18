# Event schema

*Schema version 1. Edit this file when events change, in the same commit.*

## Principles

1. **Log raw facts, interpret later.** An event says what happened (a deal ended, seat 2 won, it took 4 minutes), never what it means (the player is bored). Interpretation lives in `queries/`, where it can change without new data.
2. **Small.** About 10 events of about 200 bytes per session. Big things (a full game record) are sampled.
3. **Versioned three ways**, so data from different releases is never mixed by accident:

| Field | Where | Bump it when |
|---|---|---|
| `schema` | every batch | an event's fields change meaning or are renamed. Adding a field is fine without a bump. |
| `appVersion` + `build` | every batch | every release (`appVersion` from package.json, `build` is the git commit) |
| per-game versions (e.g. `botVersion`) | inside events | the thing it names behaves differently (a stronger bot makes old win rates incomparable) |

4. **No personal data.** No names, typed text, cookies or IP addresses. `installId` is a random string in localStorage; `sessionId` is a random string per tab visit. The collector adds `country` and `region` from Cloudflare and drops the address.

## Envelope (every batch)

```json
{ "schema": 1, "app": "spicy-rummy", "appVersion": "1.0.0", "build": "5ff8da6",
  "installId": "k3j…", "sessionId": "p9x…",
  "events": [{ "seq": 1, "t": 1765450000000, "type": "session_start", "data": { … } }] }
```

`seq` counts up within a session; the collector ignores a `(sessionId, seq)` it already has, so a resent batch never counts twice. `t` is the client's clock; `received_at` is the server's.

## Events every app gets from the client

| type | when | data |
|---|---|---|
| `session_start` | first page load in a tab | `ua` (raw user agent), `lang`, `tz`, `screen` [w, h], `viewport`, `dpr`, `touch`, `standalone`, `host`, `referrer` (domain only), `ref` (`?ref=` parameter); plus each game's `sessionData`, e.g. Ludo's `platform` (`web` or `android`) |
| `app_hidden` | tab hidden or closed | the app's `pageState()`, e.g. `screen`, `gameId`, `dealIndex`, `phase` |
| `error` | uncaught error or rejected promise (each kind once, at most 5 a session) | `source`, `message`, `stack`, `fingerprint` |

Reports (`POST /v1/reports`) are stored separately in `reports`: `category` (`blocked`, `wrong`, `idea`), `message`, optional `contact`, and `context` (device facts, the last 30 events, and whatever the app attaches).

## spicy-rummy

Seats are numbers from 0; `seat` is the reporting player's own seat. `gameId` stays the same when a game is resumed. Online, every player reports the same game, so count deals once per `(gameId, dealIndex, attempt)`.

| type | when | data |
|---|---|---|
| `game_start` | a game screen opens (also on resume, with `resumed: true`) | `gameId`, `mode` (`bots`/`online`), `seat`, `players`, `deals`, `rules` {hints, jokerFreeEnds, jokerFaceUp}, `bots` (level per seat, null for people), `botVersion`, `resumed`, `dealIndex` |
| `deal_end` | a deal is scored | `gameId`, `mode`, `seat`, `dealIndex`, `attempt`, `counted`, `outcome` (`declared`, `wrong-declaration`, `others-dropped`, `void`), `rule` (void deals), `winner`, `wrongSeat`, `points` [per seat], `roles` [per seat], `dropped` [per seat], `sawJoker` [per seat], `totals`, `durationMs`, `moves` |
| `game_end` | the last deal is scored | `gameId`, `mode`, `seat`, `winners`, `totals`, `dealsWon`, `dealsPlayed`, `durationMs`, `moves` |
| `game_record` | 20% of finished bot games | `gameId`, `record` (setup, seed, every move: replays the game exactly) |
| `game_leave` | New game / Leave room on an unfinished game | `gameId`, `mode`, `seat`, `dealIndex`, `phase`, `status`, `totals`, `moves`, `durationMs`, `idleMs` |
| `bot_error` | the engine rejected a bot's move (a bot bug) | `bot`, `phase`, `action`, `rule`, `message` |
| `link_click` | a link to GitHub or another project | `target`, `place` |

`pageState` for `app_hidden`: `screen` (`setup`, `lobby`, `game`), `mode`, `gameId`, `dealIndex`, `phase`, `moves`.

## ludo and star-hop

The two board games send the same events; Star Hop adds teams. Seats are numbers from 0 in the game's own seat order; `seat` is this device's seat (the seat marked *you*, the guest's colour online, or the first person on a shared device), null if it has none. Names typed for seats are never sent: records carry `P1`, `P2`, ….

`mode` is `bots` (one person with bots), `local` (several people on one device) or `online` (anyone playing from another device). `role` is `local`, `host` or `guest`. A local game's `gameId` is random and kept in localStorage, so a refresh resumes the same id. An online game's id comes from its starting position, so the host and every guest report the same id; count it once.

| type | when | data |
|---|---|---|
| `game_start` | a game appears (new, resumed after a refresh with `resumed: true`, or joined as a guest) | `gameId`, `mode`, `role`, `seat`, `players`, `humans`, `colors` [per seat], `bots` (style per seat: `balanced`, `hunter`, `guardian`, `racer`; null for people), `teams` (star-hop: team per seat or null), `rules`, `botVersion`, `resumed`, `moves` |
| `game_end` | the game is over | `gameId`, `mode`, `seat`, `winners` (seats in finishing order), `winnerKinds` (`person` or the bot style, per finishing place), `winnerTeams` (star-hop), `seatRank` (this device's place), `early` (ended with End game, unfinished seats ranked by progress), `takeovers` (bots that took over a seat after someone left), `progress` (pieces home per seat), `rolls`, `moves`, `durationMs`, `resumed` |
| `game_leave` | the player leaves an unfinished game | `gameId`, `mode`, `role`, `seat`, `phase`, `finished` (players already home), `progress`, `rolls`, `moves`, `durationMs` |
| `game_record` | 20% of finished `bots` games | `gameId`, `initial` (starting state, names removed), `actions` (every roll and move: replays the game exactly) |
| `link_click` | a link to another project | `target`, `place` |

`durationMs` counts from when this page first saw the game, so a resumed game's time starts at the resume. `pageState` for `app_hidden`: `screen` (`setup`, `lobby`, `join`, `game`), and in a game `mode`, `gameId`, `phase`, `moves`, `finished`.

Bug reports from these games attach `game` (id, mode, role, seat, phase, whose turn, moves) and `record` (starting state without names, and every action), unless the player unticks it.

## Adding a new app

1. Add its name to `APPS` and its site to `ALLOWED_ORIGINS` in `wrangler.toml`, and deploy.
2. Copy `client/telemetry.ts` into the app unchanged, and create one client with `createTelemetry({ endpoint, app, appVersion, build, pageState })`.
3. Track the game's own events (start, end, leave, the result of each round), raw, and document them in a section here.
4. Add the app to `src/projects.json` so the other games link to it, deploy, and run `node scripts/sync-projects.mjs` to refresh each game's built-in copy (add the new game to the script's list first).
