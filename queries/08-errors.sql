-- Q12 Which errors happen, how widely, and in which versions? Fix the ones touching most sessions first.
SELECT app,
       json_extract(data, '$.fingerprint') AS fingerprint,
       MAX(json_extract(data, '$.message')) AS message,
       COUNT(*) AS times,
       COUNT(DISTINCT session_id) AS sessions,
       GROUP_CONCAT(DISTINCT app_version) AS versions,
       datetime(MIN(received_at) / 1000, 'unixepoch') AS first_seen,
       datetime(MAX(received_at) / 1000, 'unixepoch') AS last_seen
FROM events
WHERE type IN ('error', 'bot_error')
GROUP BY app, fingerprint
ORDER BY sessions DESC, last_seen DESC
LIMIT 50;
-- One error's stack:  SELECT data FROM events WHERE json_extract(data, '$.fingerprint') = '...' LIMIT 1;
