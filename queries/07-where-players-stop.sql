-- Q10 Where do players lose interest? For unfinished games, the deal and phase they were in the
-- last time the tab was hidden or they pressed Leave.
WITH last_seen AS (
  SELECT json_extract(data, '$.gameId') AS game, type,
         json_extract(data, '$.dealIndex') AS deal_index,
         COALESCE(json_extract(data, '$.phase'), '?') AS phase,
         ROW_NUMBER() OVER (PARTITION BY json_extract(data, '$.gameId') ORDER BY received_at DESC, seq DESC) AS n
  FROM events
  WHERE type IN ('app_hidden', 'game_leave') AND json_extract(data, '$.gameId') IS NOT NULL
),
finished AS (SELECT DISTINCT json_extract(data, '$.gameId') AS game FROM events WHERE type = 'game_end')
SELECT type AS how, deal_index, phase, COUNT(*) AS games
FROM last_seen
WHERE n = 1 AND game NOT IN (SELECT game FROM finished)
GROUP BY how, deal_index, phase
ORDER BY games DESC
LIMIT 50;
