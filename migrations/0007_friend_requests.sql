-- v8: solicitudes de amistad (el otro debe aceptar)
CREATE TABLE IF NOT EXISTS friend_requests (from_email TEXT NOT NULL, to_email TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (from_email, to_email));
