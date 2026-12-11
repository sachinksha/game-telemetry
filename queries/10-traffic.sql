-- Where players come from (site copy, referring site, ?ref= from another of the games) and which
-- links they follow to other projects.
SELECT 'arrival' AS kind, app,
       json_extract(data, '$.host') AS host,
       COALESCE(json_extract(data, '$.ref'), json_extract(data, '$.referrer'), 'direct') AS source,
       COUNT(*) AS sessions
FROM events WHERE type = 'session_start'
GROUP BY app, host, source
UNION ALL
SELECT 'click', app, json_extract(data, '$.place'), json_extract(data, '$.target'), COUNT(*)
FROM events WHERE type = 'link_click'
GROUP BY app, json_extract(data, '$.place'), json_extract(data, '$.target')
ORDER BY kind, sessions DESC;
