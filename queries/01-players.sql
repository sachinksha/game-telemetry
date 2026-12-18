-- Q1 How many people play? Per app and day: sessions and distinct browsers (installs).
-- A browser is not a person: one person on a phone and a laptop counts twice; a cleared browser counts again.
-- platform: 'web', 'android' (the app; sent by Ludo after 2.7.0; older app sessions are told apart by the
-- WebView's '; wv)' in the user agent, as the app's address is https://localhost) or 'dev' (your own local runs).
SELECT app,
       COALESCE(json_extract(data, '$.platform'),
                CASE WHEN json_extract(data, '$.ua') LIKE '%; wv)%' THEN 'android'
                     WHEN json_extract(data, '$.host') IN ('localhost', '127.0.0.1') THEN 'dev'
                     ELSE 'web' END) AS platform,
       date(received_at / 1000, 'unixepoch') AS day,
       COUNT(*)                               AS sessions,
       COUNT(DISTINCT install_id)             AS browsers
FROM events
WHERE type = 'session_start'
GROUP BY app, day, platform
ORDER BY day DESC, app, platform
LIMIT 90;
