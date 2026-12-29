-- MatuView schema for MatuDB (PostgreSQL 13+)
-- Run inside the MatuDB project schema that will hold MatuView data.
-- Passwords live in MatuDB Auth. The local PIN, device private keys and
-- host-side access authorization stay on each computer.
-- These tables are meant to be accessed only by the MatuView backend.

-- Identity -------------------------------------------------------------------

-- id is the user id returned by MatuDB Auth.
CREATE TABLE IF NOT EXISTS accounts (
  id                TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  email             TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  name              TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  language          TEXT NOT NULL DEFAULT 'es' CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z]{2,4})?$'),
  terms_version     TEXT NOT NULL,
  terms_accepted_at TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at     TIMESTAMPTZ
);

-- Devices ----------------------------------------------------------------------

-- Every installation known by the signaling server.
CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY CHECK (id ~ '^[1-9][0-9]{8}$'),
  public_key    TEXT NOT NULL UNIQUE CHECK (length(public_key) = 44),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  platform      TEXT NOT NULL DEFAULT 'other' CHECK (platform IN ('win32', 'darwin', 'linux', 'other')),
  app_version   TEXT CHECK (length(app_version) <= 32),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS devices_last_seen_idx ON devices (last_seen_at);

-- Devices on which an account has signed in.
CREATE TABLE IF NOT EXISTS account_devices (
  account_id   TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  device_id    TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  linked_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, device_id)
);

CREATE INDEX IF NOT EXISTS account_devices_device_idx ON account_devices (device_id);

-- "My devices" address book synced per account.
-- Authorization to access a host is deliberately not stored here.
CREATE TABLE IF NOT EXISTS saved_devices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  alias       TEXT NOT NULL DEFAULT '' CHECK (length(alias) <= 48),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, device_id)
);

-- Authentication sessions ------------------------------------------------------

CREATE TABLE IF NOT EXISTS auth_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  device_id       TEXT REFERENCES devices (id) ON DELETE SET NULL,
  user_agent      TEXT CHECK (length(user_agent) <= 256),
  ip_address      INET,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  revoked_reason  TEXT CHECK (revoked_reason IN ('logout', 'revoke_all', 'admin', 'token_reuse', 'password_change')),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);

CREATE INDEX IF NOT EXISTS auth_sessions_active_idx
  ON auth_sessions (account_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_account_idx ON auth_sessions (account_id);

-- Rotating refresh tokens. Store only a SHA-256 hash (hex) of each token.
-- Presenting a token whose used_at is already set revokes the whole session.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  UUID NOT NULL REFERENCES auth_sessions (id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS refresh_tokens_session_idx ON refresh_tokens (session_id);
CREATE UNIQUE INDEX IF NOT EXISTS refresh_tokens_current_idx
  ON refresh_tokens (session_id) WHERE used_at IS NULL;

-- Remote sessions ------------------------------------------------------------

-- Metadata only: no screen content, chat messages, keystrokes or files.
CREATE TABLE IF NOT EXISTS remote_sessions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id         TEXT NOT NULL UNIQUE CHECK (length(request_id) BETWEEN 16 AND 64),
  viewer_device_id   TEXT REFERENCES devices (id) ON DELETE SET NULL,
  host_device_id     TEXT REFERENCES devices (id) ON DELETE SET NULL,
  viewer_account_id  TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  host_account_id    TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'active', 'completed', 'rejected', 'cancelled', 'failed')),
  reason             TEXT CHECK (length(reason) <= 200),
  control_used       BOOLEAN NOT NULL DEFAULT FALSE,
  unattended         BOOLEAN NOT NULL DEFAULT FALSE,
  relayed            BOOLEAN NOT NULL DEFAULT FALSE,
  requested_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at         TIMESTAMPTZ,
  ended_at           TIMESTAMPTZ,
  CHECK (viewer_device_id IS DISTINCT FROM host_device_id OR viewer_device_id IS NULL),
  CHECK (ended_at IS NULL OR ended_at >= requested_at)
);

CREATE INDEX IF NOT EXISTS remote_sessions_viewer_idx ON remote_sessions (viewer_account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS remote_sessions_host_idx ON remote_sessions (host_account_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS remote_sessions_host_device_idx ON remote_sessions (host_device_id, requested_at DESC);

-- Security audit ---------------------------------------------------------------

CREATE TABLE IF NOT EXISTS audit_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  device_id   TEXT REFERENCES devices (id) ON DELETE SET NULL,
  event       TEXT NOT NULL CHECK (event ~ '^[a-z_]+\.[a-z_]+$'),
  ip_address  INET,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_events_account_idx ON audit_events (account_id, created_at DESC);
