-- Where players come from (site copy, referring site, ?ref= from another of the games) and which
-- links they follow to other projects. host is the site, or 'android' (the app) or 'dev' (local runs):
-- Ludo after 2.7.0 sends platform; older app sessions are told apart by the WebView's '; wv)'
-- in the user agent, as the app's address is https://localhost.
WITH arrivals AS (
  SELECT app, data,
         COALESCE(json_extract(data, '$.platform'),
                  CASE WHEN json_extract(data, '$.ua') LIKE '%; wv)%' THEN 'android'
                       WHEN json_extract(data, '$.host') IN ('localhost', '127.0.0.1') THEN 'dev'
                       ELSE 'web' END) AS platform
  FROM events WHERE type = 'session_start'
)
SELECT 'arrival' AS kind, app,
       CASE platform WHEN 'web' THEN json_extract(data, '$.host') ELSE platform END AS host,
       COALESCE(json_extract(data, '$.ref'), json_extract(data, '$.referrer'), 'direct') AS source,
       COUNT(*) AS sessions
FROM arrivals
GROUP BY app, host, source
UNION ALL
SELECT 'click', app, json_extract(data, '$.place'), json_extract(data, '$.target'), COUNT(*)
FROM events WHERE type = 'link_click'
GROUP BY app, json_extract(data, '$.place'), json_extract(data, '$.target')
ORDER BY kind, sessions DESC;
