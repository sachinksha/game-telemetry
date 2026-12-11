-- Q7, Q8 (ludo, star-hop) Who wins whole games: a person, or which bot style? Split by bot
-- version, because a changed bot makes older numbers incomparable. Online games are reported by
-- every device, so each game is counted once. Early-ended games are left out (their order is by
-- progress, not a real finish).
WITH starts AS (
  SELECT app, json_extract(data, '$.gameId') AS game, MAX(data) AS data
  FROM events WHERE type = 'game_start' AND app IN ('ludo', 'star-hop') GROUP BY app, game
),
ends AS (
  SELECT json_extract(data, '$.gameId') AS game,
         MAX(json_extract(data, '$.winnerKinds[0]')) AS first_place,
         MAX(json_extract(data, '$.early')) AS early,
         MAX(country) AS country
  FROM events WHERE type = 'game_end' AND app IN ('ludo', 'star-hop') GROUP BY game
)
SELECT s.app,
       json_extract(s.data, '$.mode') AS mode,
       json_extract(s.data, '$.botVersion') AS bot_version,
       json_extract(s.data, '$.players') AS players,
       e.first_place AS winner_kind,
       COUNT(*) AS games_won
FROM ends e JOIN starts s ON s.game = e.game
WHERE e.early = 0
GROUP BY s.app, mode, bot_version, players, winner_kind
ORDER BY s.app, mode, bot_version, players, games_won DESC;

-- Variations:
--   by country: add e.country to SELECT and GROUP BY (Q9)
--   how this device's player placed: use '$.seatRank' from game_end
