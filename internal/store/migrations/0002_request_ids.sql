-- Correlate query history and audit events with process logs.
ALTER TABLE query_history ADD COLUMN request_id TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_events ADD COLUMN request_id TEXT NOT NULL DEFAULT '';

CREATE INDEX idx_query_history_request_id ON query_history(request_id);
CREATE INDEX idx_audit_events_request_id ON audit_events(request_id);
