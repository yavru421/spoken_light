-- Spoken Light Phase 2: Live Usage Metering, Per-Room Lexicons & Privacy Hygiene
-- Additive & hygiene migration for D1 database: spoken_light_lexicon

-- 1. Rebuild empty usage_ledger with full operational metering + legacy auth compatibility
DROP TABLE IF EXISTS usage_ledger;

CREATE TABLE usage_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  account_id TEXT,
  room_slug TEXT,
  engine TEXT NOT NULL DEFAULT 'nova-3',
  active_audio_seconds REAL NOT NULL DEFAULT 0,
  delta_seconds INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  estimated_neurons REAL NOT NULL DEFAULT 0,
  captions_count INTEGER NOT NULL DEFAULT 0,
  peak_viewers INTEGER NOT NULL DEFAULT 0,
  languages_json TEXT NOT NULL DEFAULT '[]',
  avg_translate_ms INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  close_reason TEXT,
  reason TEXT NOT NULL DEFAULT 'stream_session',
  external_ref TEXT UNIQUE,
  started_at INTEGER,
  ended_at INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_tenant_created ON usage_ledger(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_engine_created ON usage_ledger(engine, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_account_created ON usage_ledger(account_id, created_at DESC);

-- 2. Per-room persisted lexicon & privacy settings (strict tenant isolation)
CREATE TABLE IF NOT EXISTS room_lexicons (
  tenant_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  preset TEXT NOT NULL DEFAULT 'general',
  terms TEXT NOT NULL DEFAULT '',
  include_base_pack INTEGER NOT NULL DEFAULT 1,
  archive_opt_in INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. Reusable optional global base vocabulary packs (never leaks another room's custom names)
CREATE TABLE IF NOT EXISTS lexicon_packs (
  pack_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  terms TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT OR REPLACE INTO lexicon_packs (pack_key, label, terms, updated_at) VALUES (
  'biblical_core',
  'Biblical & Theological Core Pack',
  'Jesus Christ, Lord Jesus Christ, Holy Spirit, Scripture, Gospel, Old Testament, New Testament, Genesis, Exodus, Leviticus, Deuteronomy, Psalms, Proverbs, Isaiah, Jeremiah, Ezekiel, Habakkuk, Nebuchadnezzar, Mephibosheth, Melchizedek, Zerubbabel, Nicodemus, Barnabas, Epaphroditus, Onesimus, Capernaum, Gethsemane, Golgotha, Ephesians, Philippians, Colossians, Thessalonians, Corinthians, Revelation, prosopolempsia, sanctification, justification, propitiation, sovereignty',
  CURRENT_TIMESTAMP
);

INSERT OR REPLACE INTO lexicon_packs (pack_key, label, terms, updated_at) VALUES (
  'wisconsin_local',
  'Central Wisconsin Proper Nouns Pack',
  'Weyauwega, Oconomowoc, Waukesha, Manitowoc, Fond du Lac, Sheboygan, Chequamegon, Wisconsin Rapids, Plover, Stevens Point, Marshfield, Wausau',
  CURRENT_TIMESTAMP
);

-- Seed Calvary Baptist room lexicon from existing production terms (opt-in archiving defaults OFF for pastoral privacy)
INSERT OR IGNORE INTO room_lexicons (tenant_id, display_name, preset, terms, include_base_pack, archive_opt_in, updated_by)
VALUES (
  'calvary',
  'Calvary Baptist Church',
  'church',
  'Pastor Jay, Pastor Zach, Calvary Baptist Church, Gospel, Christ, Scripture, James, James 2, Epistle of James, partiality, favoritism, sin of partiality, prosopolempsia, face value, show no partiality, Lord Jesus Christ, Lord of glory, gold ring, fine clothing, assembly, poor man in shabby clothes, shabby clothing, shabby apparel, distinctions, judges with evil thoughts, grace and mercy, beneficiaries of God''s grace',
  1,
  0,
  'migration_002'
);

-- 4. Close the 34 stale 'recording' sermon rows cleanly (non-destructive)
-- 4a. Recover rows with substantial real transcripts (>= 10 captions) into 'archived'
UPDATE sermons
SET
  status = 'archived',
  word_count = COALESCE((
    SELECT SUM(LENGTH(TRIM(text)) - LENGTH(REPLACE(TRIM(text), ' ', '')) + 1)
    FROM sermon_captions c
    WHERE c.sermon_id = sermons.id AND TRIM(c.text) != ''
  ), word_count),
  duration_seconds = MAX(
    COALESCE(duration_seconds, 0),
    COALESCE((SELECT CAST(MAX(timestamp_ms) / 1000 AS INTEGER) FROM sermon_captions c WHERE c.sermon_id = sermons.id), 0)
  ),
  summary = COALESCE(NULLIF(summary, ''), 'Recovered legacy sermon transcript (auto-closed during hygiene audit).'),
  updated_at = CURRENT_TIMESTAMP
WHERE status = 'recording'
  AND (SELECT COUNT(*) FROM sermon_captions c WHERE c.sermon_id = sermons.id) >= 10;

-- 4b. Mark empty or tiny (< 10 captions) legacy test rows as 'abandoned'
UPDATE sermons
SET
  status = 'abandoned',
  updated_at = CURRENT_TIMESTAMP
WHERE status = 'recording'
  AND (SELECT COUNT(*) FROM sermon_captions c WHERE c.sermon_id = sermons.id) < 10;
