-- Q3 Which devices? Parsed from the raw user agent here, so the rules can improve without new data.
WITH s AS (
  SELECT app, install_id,
         json_extract(data, '$.ua')    AS ua,
         json_extract(data, '$.touch') AS touch,
         json_extract(data, '$.screen[0]') AS width
  FROM events WHERE type = 'session_start'
)
SELECT app,
       CASE WHEN ua LIKE '%iPhone%' OR ua LIKE '%iPad%' OR (ua LIKE '%Macintosh%' AND touch = 1) THEN 'iOS'
            WHEN ua LIKE '%Android%' THEN 'Android'
            WHEN ua LIKE '%Windows%' THEN 'Windows'
            WHEN ua LIKE '%Mac OS X%' THEN 'macOS'
            WHEN ua LIKE '%CrOS%' THEN 'ChromeOS'
            WHEN ua LIKE '%Linux%' THEN 'Linux'
            ELSE 'other' END AS os,
       CASE WHEN ua LIKE '%Mobile%' OR (touch = 1 AND width < 768) THEN 'phone'
            WHEN touch = 1 THEN 'tablet or touch laptop'
            ELSE 'desktop' END AS device,
       CASE WHEN ua LIKE '%Edg/%' THEN 'Edge' WHEN ua LIKE '%Firefox/%' THEN 'Firefox'
            WHEN ua LIKE '%SamsungBrowser%' THEN 'Samsung' WHEN ua LIKE '%Chrome/%' THEN 'Chrome'
            WHEN ua LIKE '%Safari/%' THEN 'Safari' ELSE 'other' END AS browser,
       COUNT(DISTINCT install_id) AS browsers
FROM s
GROUP BY app, os, device, browser
ORDER BY browsers DESC;
