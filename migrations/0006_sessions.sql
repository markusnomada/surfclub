-- v7: destacados, dirección de la ola, postura del surfista
ALTER TABLE videos ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE videos ADD COLUMN wave_dir TEXT;
ALTER TABLE members ADD COLUMN stance TEXT;
