-- Q6, Q10 Do games get finished, and how long do they take? One row per game id.
-- 'left' = the player pressed New game / Leave; 'unfinished' = no end and no leave (closed the tab, or still playing).
WITH games AS (
  SELECT app, json_extract(data, '$.gameId') AS game, MIN(app_version) AS version,
         MAX(json_extract(data, '$.mode')) AS mode,
         MAX(json_extract(data, '$.deals')) AS deals
  FROM events WHERE type = 'game_start' GROUP BY app, game
),
ends AS (
  SELECT json_extract(data, '$.gameId') AS game, MAX(json_extract(data, '$.durationMs')) AS ms
  FROM events WHERE type = 'game_end' GROUP BY game
),
leaves AS (
  SELECT DISTINCT json_extract(data, '$.gameId') AS game FROM events WHERE type = 'game_leave'
)
SELECT g.app, g.version, g.mode, g.deals,
       COUNT(*) AS games,
       SUM(e.game IS NOT NULL) AS finished,
       SUM(e.game IS NULL AND l.game IS NOT NULL) AS left,
       SUM(e.game IS NULL AND l.game IS NULL) AS unfinished,
       ROUND(100.0 * SUM(e.game IS NOT NULL) / COUNT(*), 1) AS finished_pct,
       ROUND(AVG(e.ms) / 60000.0, 1) AS avg_minutes_when_finished
FROM games g LEFT JOIN ends e ON e.game = g.game LEFT JOIN leaves l ON l.game = g.game
GROUP BY g.app, g.version, g.mode, g.deals
ORDER BY games DESC;
