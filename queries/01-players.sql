-- Q1 How many people play? Per app and day: sessions and distinct browsers (installs).
-- A browser is not a person: one person on a phone and a laptop counts twice; a cleared browser counts again.
SELECT app,
       date(received_at / 1000, 'unixepoch') AS day,
       COUNT(*)                               AS sessions,
       COUNT(DISTINCT install_id)             AS browsers
FROM events
WHERE type = 'session_start'
GROUP BY app, day
ORDER BY day DESC, app
LIMIT 90;
