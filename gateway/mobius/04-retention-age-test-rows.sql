UPDATE mobiusdb.lookup SET ct = DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 95 DAY, '%Y%m%dT%H%i%s')
  WHERE ri = '/Mobius/sensor01/retention-test/age95' AND ty = 4;
UPDATE mobiusdb.lookup SET ct = DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 88 DAY, '%Y%m%dT%H%i%s')
  WHERE ri = '/Mobius/sensor01/retention-test/age88' AND ty = 4;
