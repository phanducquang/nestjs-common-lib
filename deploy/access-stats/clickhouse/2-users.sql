-- The Collector can only insert, Grafana can only read the statistics.
-- These passwords are for the local docker compose setup. Change them anywhere else.
CREATE USER IF NOT EXISTS access_stats_writer IDENTIFIED BY 'local-writer';
-- The materialized view reads the inserted rows as this user. The Null table itself never returns data.
GRANT INSERT, SELECT ON access_stats.otel_logs TO access_stats_writer;

CREATE USER IF NOT EXISTS access_stats_reader IDENTIFIED BY 'local-reader' SETTINGS readonly = 2;
GRANT SELECT ON access_stats.access_events TO access_stats_reader;
