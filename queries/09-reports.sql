-- Q11 Bug reports to look at, most urgent first: 'blocked' before 'wrong' before 'idea', newest first.
-- Mark one done:  UPDATE reports SET status = 'fixed' WHERE id = 12;
-- Replay one: spicy-rummy, paste context.record into the game's "Load a game record" box;
-- ludo and star-hop, replay(context.record.initial, context.record.actions) from src/game/history.ts.
SELECT id, app, app_version, category,
       substr(message, 1, 120) AS message,
       contact, country,
       json_extract(context, '$.record') IS NOT NULL AS has_record,
       datetime(received_at / 1000, 'unixepoch') AS received
FROM reports
WHERE status = 'new'
ORDER BY CASE category WHEN 'blocked' THEN 0 WHEN 'wrong' THEN 1 ELSE 2 END, received_at DESC
LIMIT 50;
