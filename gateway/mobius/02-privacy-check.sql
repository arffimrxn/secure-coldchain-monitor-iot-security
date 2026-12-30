SELECT ri, ty, lbl FROM mobiusdb.lookup WHERE ty IN (1, 2, 3) ORDER BY ri;
SELECT l.pi, MIN(l.ct) AS oldest_utc, MAX(l.ct) AS newest_utc, COUNT(*) AS readings
  FROM mobiusdb.lookup l WHERE l.ty = 4 GROUP BY l.pi;
(SELECT pi, LEFT(con, 300) AS sample FROM mobiusdb.cin WHERE pi = '/Mobius/sensor01/telemetry' ORDER BY ri DESC LIMIT 2)
UNION ALL
(SELECT pi, LEFT(con, 300) FROM mobiusdb.cin WHERE pi = '/Mobius/sensor02/telemetry' ORDER BY ri DESC LIMIT 2);
