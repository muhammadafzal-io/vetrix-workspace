-- Private files kept in the clinic database (decided 30 Nov 2026: visit photos
-- live in Neon in every environment, replacing the plan to use Google Cloud
-- Storage). One row per file, keyed by the same storage key a bucket would
-- use (visit_photos.storage_key / thumb_key), so the files can be copied to
-- object storage later without changing any key.
--
-- Files are never public: the app reads them only through a route that checks
-- the person's permission. A row is written once and never changed; it is
-- removed only to undo an upload whose visit_photos row was not saved.
-- Large values are stored out of line by Postgres (TOAST), so queries that do
-- not select `bytes` stay fast.

CREATE TABLE stored_files (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 500),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 10485760),
  bytes bytea NOT NULL CHECK (octet_length(bytes) = byte_size),
  created_at timestamptz NOT NULL DEFAULT now()
);
