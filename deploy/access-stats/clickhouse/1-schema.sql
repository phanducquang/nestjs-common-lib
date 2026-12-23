-- Tables behind the access statistics dashboard. Safe to run more than once.
CREATE DATABASE IF NOT EXISTS access_stats;

-- One row per finished request, kept for 90 days.
-- The Collector may deliver a batch again after a failure. The repeated rows have
-- the same sorting key, so FINAL counts them once.
CREATE TABLE IF NOT EXISTS access_stats.access_events
(
    ts          DateTime64(3, 'UTC'),
    service     LowCardinality(String),
    method      LowCardinality(String),
    route       LowCardinality(String), -- empty when no route matched
    status      UInt16,                 -- 0 when the client left before a response
    outcome     LowCardinality(String),
    duration_ms Float64,
    user_type   LowCardinality(String), -- user or anonymous
    user_id     String,                 -- empty for anonymous
    request_id  String,
    event_id    String
)
ENGINE = ReplacingMergeTree
PARTITION BY toDate(ts)
ORDER BY (service, route, method, ts, event_id)
TTL toDateTime(ts) + INTERVAL 90 DAY
SETTINGS ttl_only_drop_parts = 1;

-- Columns written by the Collector's ClickHouse exporter. The Null engine stores
-- nothing: rows only pass through to the materialized view.
CREATE TABLE IF NOT EXISTS access_stats.otel_logs
(
    Timestamp          DateTime64(9),
    TraceId            String,
    SpanId             String,
    TraceFlags         UInt8,
    SeverityText       LowCardinality(String),
    SeverityNumber     UInt8,
    ServiceName        LowCardinality(String),
    Body               String,
    ResourceSchemaUrl  LowCardinality(String),
    ResourceAttributes Map(LowCardinality(String), String),
    ScopeSchemaUrl     LowCardinality(String),
    ScopeName          String,
    ScopeVersion       LowCardinality(String),
    ScopeAttributes    Map(LowCardinality(String), String),
    LogAttributes      Map(LowCardinality(String), String),
    EventName          String
)
ENGINE = Null;

CREATE MATERIALIZED VIEW IF NOT EXISTS access_stats.access_events_mv TO access_stats.access_events AS
SELECT
    Timestamp                                                  AS ts,
    ServiceName                                                AS service,
    LogAttributes['http.request.method']                       AS method,
    LogAttributes['http.route']                                AS route,
    toUInt16OrZero(LogAttributes['http.response.status_code']) AS status,
    LogAttributes['outcome']                                   AS outcome,
    toFloat64OrZero(LogAttributes['duration_ms'])              AS duration_ms,
    LogAttributes['user.type']                                 AS user_type,
    LogAttributes['user.id']                                   AS user_id,
    LogAttributes['request.id']                                AS request_id,
    LogAttributes['log.record.uid']                            AS event_id
FROM access_stats.otel_logs
WHERE ScopeName = 'access-stats';
