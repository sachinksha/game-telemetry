-- Q7, Q8, Q9 Who wins deals: the player, or which bot level? Split by bot version, because a
-- stronger bot makes older numbers incomparable. Online games are reported by every player, so
-- each deal is counted once (by game, deal and attempt).
WITH starts AS (
  SELECT json_extract(data, '$.gameId') AS game,
         MAX(data) AS data -- any one report of the start
  FROM events WHERE type = 'game_start' GROUP BY game
),
deals AS (
  SELECT json_extract(data, '$.gameId') AS game,
         json_extract(data, '$.dealIndex') AS deal_index,
         json_extract(data, '$.attempt') AS attempt,
         MAX(json_extract(data, '$.winner')) AS winner,
         MAX(json_extract(data, '$.seat')) AS seat,
         MAX(country) AS country
  FROM events
  WHERE type = 'deal_end' AND json_extract(data, '$.counted') = 1 AND json_extract(data, '$.winner') IS NOT NULL
  GROUP BY game, deal_index, attempt
)
SELECT json_extract(s.data, '$.mode') AS mode,
       json_extract(s.data, '$.botVersion') AS bot_version,
       json_extract(s.data, '$.players') AS players,
       COALESCE(json_extract(s.data, '$.bots[' || d.winner || ']'), 'person') AS winner_kind,
       COUNT(*) AS deals_won
FROM deals d JOIN starts s ON s.game = d.game
GROUP BY mode, bot_version, players, winner_kind
ORDER BY mode, bot_version, players, deals_won DESC;

-- Variations:
--   by country: add d.country to SELECT and GROUP BY (Q9)
--   whole games instead of deals: use type = 'game_end' and '$.winners[0]'
