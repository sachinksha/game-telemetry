-- Schema v1. One row per event, as sent: raw facts, interpreted later by the queries in queries/.
-- Times are milliseconds since the epoch. `data` is the event's JSON, read with json_extract().

CREATE TABLE events (
  id          INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL,          -- server clock
  app         TEXT    NOT NULL,          -- 'spicy-rummy', 'star-hop', ...
  app_version TEXT    NOT NULL,          -- semver from the app's package.json
  build       TEXT    NOT NULL,          -- short git SHA, or 'dev'
  schema      INTEGER NOT NULL,          -- event schema version (docs/schema.md)
  install_id  TEXT    NOT NULL,          -- random, per browser; not linked to a person
  session_id  TEXT    NOT NULL,          -- random, per tab visit
  seq         INTEGER NOT NULL,          -- order within the session
  t           INTEGER NOT NULL,          -- client clock when the event happened
  type        TEXT    NOT NULL,
  country     TEXT,                      -- ISO code from Cloudflare; the IP address is never stored
  region      TEXT,                      -- state or province, from Cloudflare
  data        TEXT    NOT NULL           -- JSON object
);

-- A retried batch must not count twice.
CREATE UNIQUE INDEX events_session_seq ON events (session_id, seq);
CREATE INDEX events_app_type_time ON events (app, type, received_at);

CREATE TABLE reports (
  id          INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL,
  app         TEXT    NOT NULL,
  app_version TEXT    NOT NULL,
  build       TEXT    NOT NULL,
  install_id  TEXT    NOT NULL,
  session_id  TEXT    NOT NULL,
  country     TEXT,
  category    TEXT    NOT NULL,          -- 'blocked' | 'wrong' | 'idea'
  message     TEXT    NOT NULL,
  contact     TEXT,                      -- optional, only if the player typed one
  context     TEXT    NOT NULL,          -- JSON: device, recent events, errors, game record
  status      TEXT    NOT NULL DEFAULT 'new'  -- 'new' | 'triaged' | 'fixed' | 'wontfix'
);

CREATE INDEX reports_app_time ON reports (app, received_at);
