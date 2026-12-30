SELECT UTC_TIMESTAMP() AS now_utc;
SELECT rn, ct FROM mobiusdb.lookup
  WHERE ty = 4 AND pi = '/Mobius/sensor01/retention-test' AND rn IN ('age95', 'age88', 'fresh') ORDER BY ct;
SELECT COUNT(*) AS readings_older_than_90_days FROM mobiusdb.lookup
  WHERE ty = 4 AND pi IN ('/Mobius/sensor01/telemetry', '/Mobius/sensor02/telemetry')
    AND ct < DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 90 DAY, '%Y%m%dT%H%i%s');
SELECT COUNT(*) AS orphan_cin FROM mobiusdb.cin c LEFT JOIN mobiusdb.lookup l ON l.ri = c.ri WHERE l.ri IS NULL;
SELECT ty, COUNT(*) AS devices_containers_acps FROM mobiusdb.lookup WHERE ty IN (1, 2, 3) GROUP BY ty;
SELECT EVENT_NAME, DEFINER, STATUS, INTERVAL_VALUE, INTERVAL_FIELD, LAST_EXECUTED
  FROM information_schema.EVENTS WHERE EVENT_SCHEMA = 'mobiusdb';
