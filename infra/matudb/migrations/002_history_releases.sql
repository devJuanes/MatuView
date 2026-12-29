-- Connection history details and application releases.
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS viewer_name TEXT CHECK (length(viewer_name) <= 64);
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS host_name TEXT CHECK (length(host_name) <= 64);
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS viewer_platform TEXT CHECK (viewer_platform IN ('win32', 'darwin', 'linux', 'other'));
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS host_platform TEXT CHECK (host_platform IN ('win32', 'darwin', 'linux', 'other'));
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0);
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS viewer_hidden BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE remote_sessions ADD COLUMN IF NOT EXISTS host_hidden BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS remote_sessions_viewer_device_idx ON remote_sessions (viewer_device_id, requested_at DESC);

UPDATE remote_sessions s SET viewer_name = d.name, viewer_platform = d.platform FROM devices d WHERE s.viewer_device_id = d.id AND s.viewer_name IS NULL;
UPDATE remote_sessions s SET host_name = d.name, host_platform = d.platform FROM devices d WHERE s.host_device_id = d.id AND s.host_name IS NULL;
UPDATE remote_sessions SET duration_seconds = GREATEST(0, round(EXTRACT(EPOCH FROM (ended_at - started_at))))::int WHERE started_at IS NOT NULL AND ended_at IS NOT NULL AND duration_seconds = 0;

-- Published desktop versions. Installers live in the server releases folder.
CREATE TABLE IF NOT EXISTS app_releases (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version       TEXT NOT NULL UNIQUE CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  channel       TEXT NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable', 'beta')),
  mandatory     BOOLEAN NOT NULL DEFAULT FALSE,
  published     BOOLEAN NOT NULL DEFAULT TRUE,
  notes         TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  manifest      JSONB NOT NULL DEFAULT '{}'::jsonb,
  signature     TEXT NOT NULL DEFAULT '' CHECK (length(signature) <= 128),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_releases_channel_idx ON app_releases (channel, created_at DESC);
