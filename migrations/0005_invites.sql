-- v5: invitaciones, registro con correo, restablecer clave por el admin, bienvenida
ALTER TABLE members ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN invited_by TEXT;
CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL, used_by TEXT, used_at TEXT);
CREATE TABLE IF NOT EXISTS password_resets (token TEXT PRIMARY KEY, email TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL, used_at TEXT);
-- quién puede invitar (los admin siempre pueden)
ALTER TABLE members ADD COLUMN can_invite INTEGER NOT NULL DEFAULT 0;
-- cupo de invitaciones por persona (0 = no puede invitar; los admin no tienen límite)
ALTER TABLE members ADD COLUMN invite_quota INTEGER NOT NULL DEFAULT 0;
UPDATE members SET invite_quota = 3 WHERE can_invite = 1 AND invite_quota = 0;
-- notificaciones dentro de la app
CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, email TEXT NOT NULL, kind TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT);
CREATE INDEX IF NOT EXISTS idx_notifications ON notifications(email, created_at);
