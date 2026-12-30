-- M12: only readings (ty = 4) in our own containers. Never devices, containers or ACPs.
CREATE USER IF NOT EXISTS 'mobius_purge'@'localhost' IDENTIFIED BY RANDOM PASSWORD ACCOUNT LOCK;
GRANT EVENT ON mobiusdb.* TO 'mobius_purge'@'localhost';
GRANT SELECT, DELETE ON mobiusdb.lookup TO 'mobius_purge'@'localhost';
SET PERSIST event_scheduler = ON;

USE mobiusdb;
DROP EVENT IF EXISTS purge_telemetry_90d;
CREATE DEFINER = 'mobius_purge'@'localhost' EVENT purge_telemetry_90d
  ON SCHEDULE EVERY 1 HOUR STARTS CURRENT_TIMESTAMP + INTERVAL 1 MINUTE
  ON COMPLETION PRESERVE
  COMMENT 'M12: delete readings before they are 90 days old'
  DO DELETE FROM mobiusdb.lookup
     WHERE ty = 4
       AND pi IN ('/Mobius/sensor01/telemetry', '/Mobius/sensor02/telemetry',
                  '/Mobius/sensor01/retention-test', '/Mobius/sensor02/retention-test')
       AND ct < DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 89 DAY, '%Y%m%dT%H%i%s');
