-- Q12 Do players come back? For each app and the week a browser first visited: how many came
-- back on a later day, how many started another game on a later day, and how many came back
-- within 7 days. Split by the version they first saw, so a release can be compared with the
-- one before it.
-- A browser is not a person (see Q1): a cleared browser or a second device looks like a new one,
-- so these numbers lean low. Browsers first seen less than 7 days ago haven't had a full week,
-- so the 7-day columns count only the older ones (with_full_week).
WITH visits AS (
  SELECT app, install_id, app_version, type, date(received_at / 1000, 'unixepoch') AS day
  FROM events
  WHERE type IN ('session_start', 'game_start')
),
firsts AS (
  SELECT app, install_id, MIN(day) AS first_day
  FROM visits
  WHERE type = 'session_start'
  GROUP BY app, install_id
),
browsers AS (
  SELECT f.app, f.install_id, f.first_day,
         (SELECT MIN(v2.app_version) FROM visits v2
           WHERE v2.app = f.app AND v2.install_id = f.install_id AND v2.day = f.first_day) AS first_version,
         MAX(v.day > f.first_day)                                                       AS came_back,
         MAX(v.type = 'game_start' AND v.day > f.first_day)                             AS played_again,
         MAX(v.day > f.first_day AND julianday(v.day) - julianday(f.first_day) <= 7)    AS back_7d,
         julianday('now') - julianday(f.first_day) >= 7                                 AS full_week
  FROM firsts f
  JOIN visits v ON v.app = f.app AND v.install_id = f.install_id
  GROUP BY f.app, f.install_id
)
SELECT app,
       date(first_day, '-6 days', 'weekday 1')                              AS first_week,  -- its Monday
       first_version,
       COUNT(*)                                                              AS new_browsers,
       SUM(came_back)                                                        AS came_back,
       ROUND(100.0 * SUM(came_back) / COUNT(*), 1)                           AS came_back_pct,
       SUM(played_again)                                                     AS played_again,
       SUM(full_week)                                                        AS with_full_week,
       SUM(back_7d * full_week)                                              AS back_within_7_days,
       ROUND(100.0 * SUM(back_7d * full_week) / NULLIF(SUM(full_week), 0), 1) AS back_within_7_days_pct
FROM browsers
GROUP BY app, first_week, first_version
ORDER BY first_week DESC, app, first_version
LIMIT 200;
