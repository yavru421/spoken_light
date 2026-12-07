-- Spoken Light Sermon Archive Schema (Multi-Tenant & White-Label)
-- Database: spoken_light_lexicon

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,               -- e.g. 'calvary', 'faith', 'grace'
  name TEXT NOT NULL,                -- e.g. 'Calvary Baptist Church'
  subdomain TEXT UNIQUE NOT NULL,    -- e.g. 'calvary', 'spokenlight'
  custom_domain TEXT,                -- e.g. 'calvary.spokenlight.app'
  branding_json TEXT,                -- JSON: { "logoUrl": "", "primaryColor": "#3b82f6", "tagline": "AV Soundboard Console" }
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sermons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  title TEXT NOT NULL,
  speaker TEXT NOT NULL,
  service_date TEXT NOT NULL,
  summary TEXT,
  key_points TEXT,                   -- JSON array of strings
  duration_seconds INTEGER DEFAULT 0,
  word_count INTEGER DEFAULT 0,
  wpm INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'recording', -- 'recording', 'processing', 'archived'
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sermon_captions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  sermon_id TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  text TEXT NOT NULL,
  translated_text TEXT,
  target_lang TEXT,
  source_lang TEXT DEFAULT 'en',
  engine TEXT DEFAULT 'nova-3',
  stt_ts_ms INTEGER,
  stt_latency_ms INTEGER,
  translate_ms INTEGER,
  e2e_ms INTEGER,
  FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sermon_scriptures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  sermon_id TEXT NOT NULL,
  reference TEXT NOT NULL,
  book TEXT,
  chapter INTEGER,
  verse INTEGER,
  detected_at_ms INTEGER NOT NULL,
  FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sermon_chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  sermon_id TEXT NOT NULL,
  chapter_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  start_time_ms INTEGER NOT NULL,
  end_time_ms INTEGER,
  scripture_anchor TEXT,
  summary TEXT,
  FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS booth_users (
  username TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS system_config (
  key TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'calvary',
  value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS context (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  theological_context TEXT NOT NULL,
  context_string TEXT
);

CREATE INDEX IF NOT EXISTS idx_sermon_captions_sermon_id ON sermon_captions(sermon_id);
CREATE INDEX IF NOT EXISTS idx_sermon_scriptures_sermon_id ON sermon_scriptures(sermon_id);
CREATE INDEX IF NOT EXISTS idx_sermon_chapters_sermon_id ON sermon_chapters(sermon_id);
CREATE INDEX IF NOT EXISTS idx_sermons_created_at ON sermons(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sermons_tenant_id ON sermons(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenants_subdomain ON tenants(subdomain);

-- Phase 1: Accounts, Revocable Sessions, Room Ownership, Minute Metering & Admin Controls
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  seconds_remaining INTEGER NOT NULL DEFAULT 3600,
  seconds_used_total INTEGER NOT NULL DEFAULT 0,
  is_unlimited INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rooms (
  slug TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  default_source_lang TEXT NOT NULL DEFAULT 'en',
  default_target_lang TEXT NOT NULL DEFAULT 'es',
  context_preset TEXT NOT NULL DEFAULT 'general',
  custom_context TEXT NOT NULL DEFAULT '',
  overlay_style TEXT NOT NULL DEFAULT 'broadcast',
  overlay_scale REAL NOT NULL DEFAULT 1.0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS usage_ledger (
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
  p95_translate_ms INTEGER NOT NULL DEFAULT 0,
  max_translate_ms INTEGER NOT NULL DEFAULT 0,
  avg_stt_ms INTEGER NOT NULL DEFAULT 0,
  avg_e2e_ms INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  close_reason TEXT,
  reason TEXT NOT NULL DEFAULT 'stream_session',
  external_ref TEXT UNIQUE,
  started_at INTEGER,
  ended_at INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
);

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

CREATE TABLE IF NOT EXISTS lexicon_packs (
  pack_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  terms TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  label TEXT,
  trial_seconds INTEGER NOT NULL DEFAULT 3600,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses_count INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  created_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_account_id ON sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_rooms_account_id ON rooms(account_id);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_tenant_created ON usage_ledger(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_engine_created ON usage_ledger(engine, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_account_created ON usage_ledger(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_password_resets_account_id ON password_resets(account_id);
