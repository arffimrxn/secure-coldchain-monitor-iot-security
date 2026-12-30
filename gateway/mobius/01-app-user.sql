-- M5/M6: Mobius no longer logs in as root.
CREATE USER 'mobius_app'@'localhost' IDENTIFIED BY RANDOM PASSWORD;
GRANT SELECT, INSERT, UPDATE, DELETE ON mobiusdb.* TO 'mobius_app'@'localhost';
-- Mobius runs "CREATE TABLE IF NOT EXISTS schema_migrations" at every start.
GRANT CREATE ON mobiusdb.schema_migrations TO 'mobius_app'@'localhost';
SHOW GRANTS FOR 'mobius_app'@'localhost';
