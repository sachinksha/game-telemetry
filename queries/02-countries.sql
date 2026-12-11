-- Q2 Where are players from? Browsers per country (and region) over the last 30 days.
SELECT app, country, region, COUNT(DISTINCT install_id) AS browsers, COUNT(*) AS sessions
FROM events
WHERE type = 'session_start' AND received_at > (strftime('%s', 'now', '-30 days') * 1000)
GROUP BY app, country, region
ORDER BY browsers DESC
LIMIT 100;
