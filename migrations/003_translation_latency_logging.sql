-- Migration 003: Per-Caption Translation & End-to-End Latency Telemetry
-- Adds translated text + real-time latency columns to sermon_captions and latency percentiles to usage_ledger.
-- Also enables archive_opt_in for calvary so Sunday services automatically persist EN + ES captions & timing.

ALTER TABLE sermon_captions ADD COLUMN translated_text TEXT;
ALTER TABLE sermon_captions ADD COLUMN target_lang TEXT;
ALTER TABLE sermon_captions ADD COLUMN source_lang TEXT DEFAULT 'en';
ALTER TABLE sermon_captions ADD COLUMN engine TEXT DEFAULT 'nova-3';
ALTER TABLE sermon_captions ADD COLUMN stt_ts_ms INTEGER;
ALTER TABLE sermon_captions ADD COLUMN stt_latency_ms INTEGER;
ALTER TABLE sermon_captions ADD COLUMN translate_ms INTEGER;
ALTER TABLE sermon_captions ADD COLUMN e2e_ms INTEGER;

ALTER TABLE usage_ledger ADD COLUMN p95_translate_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_ledger ADD COLUMN max_translate_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_ledger ADD COLUMN avg_stt_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_ledger ADD COLUMN avg_e2e_ms INTEGER NOT NULL DEFAULT 0;

UPDATE room_lexicons
SET archive_opt_in = 1, updated_at = CURRENT_TIMESTAMP
WHERE tenant_id = 'calvary';
