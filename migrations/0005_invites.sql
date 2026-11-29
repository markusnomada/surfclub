-- v5: invitaciones, registro con correo, restablecer clave por el admin, bienvenida
ALTER TABLE members ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN invited_by TEXT;
CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL, used_by TEXT, used_at TEXT);
CREATE TABLE IF NOT EXISTS password_resets (token TEXT PRIMARY KEY, email TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL, used_at TEXT);
