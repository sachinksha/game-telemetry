-- Q4, Q5 Which game setups do players choose? Solo with bots or online, players, deals, bot mix.
-- Resumed games are left out so each game counts once. (spicy-rummy event fields: docs/schema.md)
SELECT app,
       json_extract(data, '$.mode')    AS mode,
       json_extract(data, '$.players') AS players,
       json_extract(data, '$.deals')   AS deals,
       json_extract(data, '$.bots')    AS bots,
       COUNT(DISTINCT json_extract(data, '$.gameId')) AS games
FROM events
WHERE type = 'game_start' AND json_extract(data, '$.resumed') = 0
GROUP BY app, mode, players, deals, bots
ORDER BY games DESC
LIMIT 50;
